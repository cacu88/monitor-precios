import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { alertsSent, listings, products } from '../src/db/schema';
import { buildMessages, computeAlerts, deliverAlerts, pendingAlerts, queueAlerts, type QueuedAlert } from '../src/lib/alert-run';
import { getAlertStores, setAlertStores } from '../src/lib/settings';
import { saveCheck } from '../src/lib/scrape';
import { escapeHtml, sendTelegram } from '../src/lib/telegram';

let dir: string;
let db: Db;
let close: () => void;
let disco: number;
let eldorado: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-alerts-'));
  const c = createDb(`file:${join(dir, 't.db')}`);
  db = c.db;
  close = () => c.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  const [p] = await db.insert(products).values({ name: 'Yerba <Canarias> & Co', ean: '7730241003654', myPriceCents: 20000 }).returning();
  [{ id: disco }, { id: eldorado }] = await db
    .insert(listings)
    .values([{ productId: p.id, store: 'disco', ref: 'yerba-canarias-1-kg/649007' }, { productId: p.id, store: 'eldorado', ref: '7730241003654' }])
    .returning({ id: listings.id });
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

const ok = (id: number, day: string, cents: number, stock: 'in' | 'out' | 'unknown' = 'unknown', currency: 'UYU' | 'USD' = 'UYU') =>
  saveCheck(db, id, day, day, { ok: true, adapter: 'jsonld', priceCents: cents, currency, stock });
const fail = (id: number, day: string) => saveCheck(db, id, day, day, { ok: false, adapter: 'jsonld', error: 'blocked' });
const queueDay = async (day: string) => queueAlerts(db, day, await computeAlerts(db, day));

describe('alert outbox', () => {
  test('computes alerts from stored history for listings checked today only', async () => {
    await ok(disco, '2026-12-16', 21000);
    await ok(disco, '2026-12-17', 18000); // below my 200 and -14 %
    await ok(eldorado, '2026-12-16', 19800, 'in');
    await ok(eldorado, '2026-12-17', 19800, 'out');
    const alerts = await computeAlerts(db, '2026-12-17');
    expect(alerts.map((a) => [a.store, a.type]).sort()).toEqual([['disco', 'below_my_price'], ['disco', 'price_drop'], ['eldorado', 'out_of_stock']]);
    expect(await computeAlerts(db, '2026-12-18')).toEqual([]);
  });

  test('alert stores: only the chosen ones are queued, and ones turned off later are not sent', async () => {
    for (const id of [disco, eldorado]) {
      await ok(id, '2026-12-16', 21000);
      await ok(id, '2026-12-17', 18000);
    }
    await setAlertStores(db, ['eldorado']);
    expect(new Set((await computeAlerts(db, '2026-12-17')).map((a) => a.store))).toEqual(new Set(['eldorado']));
    await queueDay('2026-12-17');
    await setAlertStores(db, ['disco']);
    const sent: string[] = [];
    expect(await deliverAlerts(db, '2026-12-17', async (t) => void sent.push(t))).toEqual({ sent: 0, pending: 0 });
    expect(sent).toEqual([]);
  });

  test('alert stores setting: default and all = null; none or unknown is refused and keeps the last one', async () => {
    expect(await getAlertStores(db)).toBeNull();
    expect(await setAlertStores(db, ['revoltijo', 'nope'])).toBe(true);
    expect(await setAlertStores(db, [])).toBe(false);
    expect(await setAlertStores(db, ['nope'])).toBe(false);
    expect(await getAlertStores(db)).toEqual(new Set(['revoltijo']));
    expect(await setAlertStores(db, ['disco', 'devoto', 'geant', 'eldorado', 'revoltijo'])).toBe(true);
    expect(await getAlertStores(db)).toBeNull();
  });

  test('queue is idempotent per listing/type/day', async () => {
    await ok(disco, '2026-12-16', 21000);
    await ok(disco, '2026-12-17', 18000);
    expect(await queueDay('2026-12-17')).toBe(2);
    expect(await queueDay('2026-12-17')).toBe(0);
    expect(await db.select().from(alertsSent)).toHaveLength(2);
  });

  test('Telegram down on the 17th → the alert is still delivered by the run of the 18th', async () => {
    await ok(disco, '2026-12-16', 21000);
    await ok(disco, '2026-12-17', 18000);
    await queueDay('2026-12-17');
    await expect(deliverAlerts(db, '2026-12-17', async () => { throw new Error('502'); })).rejects.toThrow('502');
    expect(await pendingAlerts(db, '2026-12-17')).toHaveLength(2);

    await ok(disco, '2026-12-18', 18000); // no new alert that day
    await queueDay('2026-12-18');
    const texts: string[] = [];
    expect(await deliverAlerts(db, '2026-12-18', async (t) => { texts.push(t); })).toEqual({ sent: 2, pending: 0 });
    expect(texts[0]).toContain('(del 17/12/2026)');
    expect(await pendingAlerts(db, '2026-12-18')).toEqual([]);
    // Sent once: a later run sends nothing again.
    expect(await deliverAlerts(db, '2026-12-18', async () => { throw new Error('must not send'); })).toEqual({ sent: 0, pending: 0 });
  });

  test('crash after queuing (never sent) → next run sends it', async () => {
    await ok(disco, '2026-12-16', 21000);
    await ok(disco, '2026-12-17', 18000);
    await queueDay('2026-12-17'); // process dies here
    const r = await deliverAlerts(db, '2026-12-18', async () => {});
    expect(r.sent).toBe(2);
  });

  test('pending alerts older than 7 days are not sent anymore', async () => {
    await ok(disco, '2026-12-01', 21000);
    await ok(disco, '2026-12-02', 18000);
    await queueDay('2026-12-02');
    expect(await pendingAlerts(db, '2026-12-17')).toEqual([]);
  });

  test('multi-message digest: if part 2 fails, part 1 is not re-sent on retry', async () => {
    const big: QueuedAlert[] = [];
    for (let i = 0; i < 60; i++) {
      const [p] = await db.insert(products).values({ name: `Producto ${i} ${'x'.repeat(80)}`, myPriceCents: 10000 }).returning();
      const [l] = await db.insert(listings).values({ productId: p.id, store: 'geant', ref: `p-${i}/${i}` }).returning();
      await ok(l.id, '2026-12-16', 12000);
      await ok(l.id, '2026-12-17', 9000);
    }
    await queueDay('2026-12-17');
    const sent: string[] = [];
    let calls = 0;
    await expect(deliverAlerts(db, '2026-12-17', async (t) => {
      if (++calls === 2) throw new Error('boom');
      sent.push(t);
    })).rejects.toThrow('boom');
    const firstBatch = sent[0];
    const retry: string[] = [];
    await deliverAlerts(db, '2026-12-17', async (t) => { retry.push(t); });
    expect(retry.some((t) => t === firstBatch)).toBe(false);
    expect(retry.join('').split('Producto ').length - 1 + (firstBatch.split('Producto ').length - 1)).toBe(60);
    expect(await pendingAlerts(db, '2026-12-17')).toEqual([]);
  });

  test('failing streak alert appears on day N only', async () => {
    await ok(disco, '2026-12-14', 20000);
    for (const day of ['2026-12-15', '2026-12-16', '2026-12-17']) await fail(disco, day);
    expect((await computeAlerts(db, '2026-12-17')).map((a) => [a.type, a.days])).toEqual([['failing', 3]]);
    await fail(disco, '2026-12-18');
    expect(await computeAlerts(db, '2026-12-18')).toEqual([]);
  });
});

describe('digest text', () => {
  test('groups by product, escapes HTML, UY money format, decimal comma in %', async () => {
    await ok(disco, '2026-12-16', 21000);
    await ok(disco, '2026-12-17', 18050);
    await queueDay('2026-12-17');
    const [m] = buildMessages('2026-12-17', await pendingAlerts(db, '2026-12-17'));
    expect(m.text).toContain('17/12/2026');
    expect(m.text).toContain('<b>Yerba &lt;Canarias&gt; &amp; Co</b> · objetivo $ 200');
    expect(m.text).toContain('<b>Disco</b> llegó a tu precio objetivo: $ 180,50 (antes $ 210)');
    expect(m.text).toContain('<b>Disco</b> bajó 14 %: $ 210 → $ 180,50');
    expect(m.ids).toHaveLength(2);
  });

  test('each amount uses its own currency (yesterday USD, today UYU)', async () => {
    await ok(disco, '2026-12-16', 21000, 'unknown', 'USD');
    await ok(disco, '2026-12-17', 18000, 'unknown', 'UYU');
    await queueDay('2026-12-17');
    const [m] = buildMessages('2026-12-17', await pendingAlerts(db, '2026-12-17'));
    expect(m.text).toContain('$ 180 (antes U$S 210)');
    expect(m.text).not.toContain('bajó'); // never a cross-currency drop
  });

  test('messages stay under the limit and never cut a product block', () => {
    const alerts: QueuedAlert[] = Array.from({ length: 200 }, (_, i) => ({
      id: i, checkedOn: '2026-12-17', listingId: i, productId: i, productName: `P${i} <b>`, store: 'disco',
      myPriceCents: 100, myCurrency: 'UYU', type: 'out_of_stock',
    }));
    const msgs = buildMessages('2026-12-17', alerts);
    expect(msgs.length).toBeGreaterThan(1);
    for (const m of msgs) {
      expect(m.text.length).toBeLessThanOrEqual(4000);
      expect(m.text.split('<b>').length).toBe(m.text.split('</b>').length);
    }
    expect(msgs.flatMap((m) => m.ids)).toHaveLength(200);
  });
});

describe('telegram', () => {
  test('escape', () => {
    expect(escapeHtml('a<b>&c')).toBe('a&lt;b&gt;&amp;c');
  });
  test('posts HTML to the chat; errors never contain the token', async () => {
    const sent: { body: { chat_id: string; parse_mode: string } }[] = [];
    await sendTelegram({ token: 'SECRET123', chatId: '42', text: 'hola', fetch: async (_u, init) => {
      sent.push({ body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true });
    } });
    expect(sent[0].body).toMatchObject({ chat_id: '42', parse_mode: 'HTML' });
    const apiError = sendTelegram({ token: 'SECRET123', chatId: '42', text: 'x', fetch: async () => Response.json({ ok: false, description: 'chat not found' }, { status: 400 }) });
    await expect(apiError).rejects.toThrow('chat not found');
    const netError = sendTelegram({ token: 'SECRET123', chatId: '42', text: 'x', fetch: async (u) => { throw new Error(`connect failed ${u}`); } });
    await expect(netError).rejects.toThrow('[redacted]');
    await expect(netError).rejects.not.toThrow('SECRET123');
  });
  test('429 with retry_after: waits and retries once', async () => {
    let n = 0;
    const waits: number[] = [];
    await sendTelegram({
      token: 't', chatId: '1', text: 'x', sleep: async (ms) => { waits.push(ms); },
      fetch: async () => (++n === 1 ? Response.json({ ok: false, parameters: { retry_after: 3 } }, { status: 429 }) : Response.json({ ok: true })),
    });
    expect(waits).toEqual([3000]);
    expect(n).toBe(2);
  });
  test('refuses messages over 4096 chars', async () => {
    await expect(sendTelegram({ token: 't', chatId: '1', text: 'x'.repeat(4097), fetch: async () => Response.json({ ok: true }) })).rejects.toThrow('too long');
  });

  test('size change message', () => {
    const base = { id: 1, checkedOn: '2026-12-17', listingId: 1, productId: 1, productName: 'Arroz', store: 'revoltijo', myPriceCents: null, myCurrency: 'UYU' as const };
    const [m] = buildMessages('2026-12-17', [{ ...base, type: 'size_change', previousSize: '1 kg', newSize: '900 g', unitChangePct: 11.1 }]);
    expect(m.text).toContain('📦 <b>El Revoltijo</b> cambió el tamaño: 1 kg → 900 g: sube 11,1 % por kg');
  });
});
