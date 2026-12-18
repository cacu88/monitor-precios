import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { alertsSent, listings, priceChecks, products, scrapeRuns } from '../src/db/schema';
import { CRON_TRIGGER, isCronRequest, runCron } from '../src/lib/cron';
import { PoliteClient, type FetchLike } from '../src/lib/polite-client';

const SECRET = 'a-long-enough-test-secret';
const woo = (await Bun.file(new URL('../fixtures/revoltijo-search.json', import.meta.url)).json()) as { id: number }[];

let dir: string;
let db: Db;
let close: () => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-cron-'));
  const created = createDb(`file:${join(dir, 'test.db')}`);
  db = created.db;
  close = () => created.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  const [p] = await db.insert(products).values({ name: 'Arroz' }).returning();
  const [l] = await db
    .insert(listings)
    .values([
      { productId: p.id, store: 'revoltijo', ref: String(woo[0].id) },
      { productId: p.id, store: 'disco', ref: 'arroz/1' },
    ])
    .returning();
  // Yesterday it was far more expensive: today's check must raise a price_drop.
  await db.insert(priceChecks).values({ listingId: l.id, checkedOn: '2026-12-16', checkedAt: '2026-12-16T11:00:00Z', ok: true, adapter: 'woocommerce', priceCents: 99_999_900, currency: 'UYU', stock: 'in' });
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

function client(status = 200) {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return status === 200 ? Response.json(woo[0]) : new Response('', { status });
  };
  return { client: new PoliteClient({ fetch, minDelayMs: 0 }), calls };
}
const at = (iso: string) => () => new Date(iso);
const now = at('2026-12-17T11:20:00Z');

describe('cron auth', () => {
  const h = (v?: string) => new Headers(v ? { authorization: v } : {});
  test('only the exact bearer secret', () => {
    expect(isCronRequest(h(`Bearer ${SECRET}`), SECRET)).toBe(true);
    for (const v of [undefined, SECRET, `Bearer ${SECRET}x`, 'Bearer ']) expect(isCronRequest(h(v), SECRET)).toBe(false);
  });
  test('missing or short secret = closed, even with a "matching" header', () => {
    expect(isCronRequest(h('Bearer undefined'), '')).toBe(false);
    expect(isCronRequest(h('Bearer '), '')).toBe(false);
    expect(isCronRequest(h('Bearer short'), 'short')).toBe(false);
  });
});

describe('runCron', () => {
  test('asks only El Revoltijo, queues and sends the alert; a second delivery asks nothing', async () => {
    const c = client();
    const sent: string[] = [];
    const send = async (t: string) => void sent.push(t);
    expect(await runCron({ db, client: c.client, now, send })).toMatchObject({ checkedOn: '2026-12-17', ok: 1, failed: 0, alerts: 'sent' });
    expect(c.calls.every((u) => new URL(u).host === 'www.elrevoltijo.com.uy')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('El Revoltijo');

    const again = client();
    expect(await runCron({ db, client: again.client, now, send })).toMatchObject({ ok: 0, failed: 0, skipped: 1 });
    expect(again.calls).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  test('without Telegram, or when it fails, the alert stays pending', async () => {
    expect(await runCron({ db, client: client().client, now })).toMatchObject({ ok: 1, alerts: 'queued' });
    const send = async () => { throw new Error('down'); };
    expect(await runCron({ db, client: client().client, now, send })).toMatchObject({ alerts: 'failed' });
    const rows = await db.select().from(alertsSent);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.sentAt === null)).toBe(true);
  });

  test('403 is recorded as blocked', async () => {
    expect(await runCron({ db, client: client(403).client, now })).toMatchObject({ ok: 0, failed: 1, byError: { blocked: 1 } });
  });

  test('a run that reads nothing tells the owner', async () => {
    const sent: string[] = [];
    const send = async (t: string) => void sent.push(t);
    const r = await runCron({ db, client: client(403).client, now, send });
    expect(r?.problem).toBe('no se pudo leer ningún precio (blocked: 1)');
    expect(sent.filter((t) => t.includes('falló la corrida diaria'))).toHaveLength(1);
  });

  test('a crash notifies without error details and still throws; a failing notice changes nothing', async () => {
    const sent: string[] = [];
    const send = async (t: string) => void sent.push(t);
    const c = client();
    close();
    await expect(runCron({ db, client: c.client, now, send })).rejects.toThrow();
    expect(sent).toEqual(['⚠️ <b>Monitor de precios</b>: falló la corrida diaria de El Revoltijo: se cortó con un error (ver los logs de Vercel)']);
    const down = async () => { throw new Error('down'); };
    await expect(runCron({ db, client: c.client, now, send: down })).rejects.not.toThrow('down');
    close = () => {};
  });

  test('lock: another open cron run stops it; a GitHub run or a crashed cron does not', async () => {
    const open = (trigger: string, startedAt: string) => db.insert(scrapeRuns).values({ checkedOn: '2026-12-17', startedAt, trigger });
    await open('schedule', '2026-12-17T11:19:00.000Z');
    await open(CRON_TRIGGER, '2026-12-17T11:00:00.000Z');
    expect(await runCron({ db, client: client().client, now })).not.toBeNull();
    await open(CRON_TRIGGER, '2026-12-17T11:19:00.000Z');
    const c = client();
    expect(await runCron({ db, client: c.client, now })).toBeNull();
    expect(c.calls).toHaveLength(0);
  });
});
