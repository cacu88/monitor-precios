import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { listings, priceChecks, products, scrapeRuns } from '../src/db/schema';
import { PoliteClient, type FetchLike } from '../src/lib/polite-client';
import { runScrape, saveCheck } from '../src/lib/scrape';
import { checkNow, checkNowMessage } from '../src/lib/admin';

const fixture = (name: string) => Bun.file(new URL(`../fixtures/${name}`, import.meta.url)).text();

let dir: string;
let db: Db;
let close: () => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-test-'));
  const created = createDb(`file:${join(dir, 'test.db')}`);
  db = created.db;
  close = () => created.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  const [p] = await db.insert(products).values({ name: 'Arroz', ean: '7730114000575', myPriceCents: 30000 }).returning();
  await db.insert(listings).values([
    { productId: p.id, store: 'disco', ref: 'arroz-parboiled-blue-patna-5-kg/379159' },
    { productId: p.id, store: 'devoto', ref: 'arroz-parboiled-blue-patna-5-kg/379159' },
    { productId: p.id, store: 'eldorado', ref: '7730114000148' },
  ]);
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

/** Fake stores: robots 404 everywhere; per-host behavior is configurable. */
function client(behavior: Partial<Record<string, () => Response>> = {}) {
  const calls: string[] = [];
  const disco = fixture('disco-product.html');
  const eldorado = fixture('eldorado-search.json');
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const host = new URL(url).host;
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    const custom = behavior[host];
    if (custom) return custom();
    if (host === 'www.eldorado.com.uy') return new Response(await eldorado, { status: 206 });
    return new Response(await disco, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  return { client: new PoliteClient({ fetch, minDelayMs: 0 }), calls };
}

const at = (iso: string) => () => new Date(iso);
const rows = () => db.select().from(priceChecks).orderBy(asc(priceChecks.listingId));

describe('runScrape', () => {
  test('"check now": one product only, lock against double clicks, alerts queued', async () => {
    const [other] = await db.insert(products).values({ name: 'Otro', ean: '7730241003654' }).returning();
    await db.insert(listings).values({ productId: other.id, store: 'geant', ref: 'otro/9' });
    const s = await checkNow(db, client().client, other.id, at('2026-12-17T15:00:00Z'));
    expect(s).toMatchObject({ ok: 1, active: 1 });
    // A run still open from 1 minute ago blocks a new one; an old open one (crashed) doesn't.
    await db.insert(scrapeRuns).values({ checkedOn: '2026-12-17', startedAt: '2026-12-17T15:00:00.000Z', trigger: 'admin' });
    await expect(checkNow(db, client().client, null, at('2026-12-17T15:01:00Z'))).rejects.toThrow(/en curso/);
    expect((await checkNow(db, client().client, null, at('2026-12-17T15:10:00Z'))).ok).toBe(3);
  });
  test('checkNowMessage reads only numbers', () => {
    expect(checkNowMessage('3-1-31')).toBe('Revisados: 3 con precio, 1 con error (31 ya tenían precio de hoy).');
    expect(checkNowMessage('0-0-35')).toBe('Nada para revisar: 35 ya tenían precio de hoy.');
    expect(checkNowMessage('<script>')).toBeNull();
    expect(checkNowMessage(null)).toBeNull();
  });
  test('skipped stores are never contacted nor counted', async () => {
    const c = client();
    const s = await runScrape({ db, client: c.client, now: at('2026-12-17T09:00:00Z'), skipStores: ['eldorado'] });
    expect(s).toMatchObject({ ok: 2, failed: 0, active: 2 });
    expect(c.calls.some((u) => u.includes('eldorado'))).toBe(false);
    const later = await runScrape({ db, client: client().client, now: at('2026-12-17T13:00:00Z') });
    expect(later).toMatchObject({ ok: 1, skipped: 2 }); // the other runner then checks only what's missing
  });
  test('checks every listing, one row per listing/day, run recorded', async () => {
    const s = await runScrape({ db, client: client().client, now: at('2026-12-17T09:00:00Z') });
    expect(s).toMatchObject({ checkedOn: '2026-12-17', ok: 3, failed: 0 });
    const r = await rows();
    expect(r.map((x) => [x.ok, x.priceCents, x.stock])).toEqual([[true, 30900, 'unknown'], [true, 30900, 'unknown'], [true, 29300, 'in']]);
    expect(r.every((x) => typeof x.name === 'string' && /5 ?kg/i.test(x.name!))).toBe(true); // the store's own name, with its size
    const [run] = await db.select().from(scrapeRuns);
    expect(run).toMatchObject({ okCount: 3, failCount: 0 });
    expect(run.finishedAt).not.toBeNull();
  });

  test('second run the same day skips listings already ok: no new requests, one row each', async () => {
    await runScrape({ db, client: client().client, now: at('2026-12-17T09:00:00Z') });
    const again = client({ 'www.disco.com.uy': () => new Response('', { status: 429 }) });
    const s = await runScrape({ db, client: again.client, now: at('2026-12-17T15:00:00Z') });
    expect(s).toMatchObject({ ok: 0, failed: 0, skipped: 3 });
    expect(again.calls).toEqual([]);
    expect(await rows()).toHaveLength(3);
  });

  test('saveCheck: a failure never overwrites the ok row of the same day', async () => {
    await runScrape({ db, client: client().client, now: at('2026-12-17T09:00:00Z') });
    const [l] = await db.select().from(listings).limit(1);
    await saveCheck(db, l.id, '2026-12-17', 'later', { ok: false, adapter: 'jsonld', error: 'blocked', detail: '429' });
    expect((await rows())[0]).toMatchObject({ ok: true, priceCents: 30900, checkedAt: '2026-12-17T09:00:00.000Z' });
  });

  test('non-integer or non-positive price is stored as a parse error, never as ok', async () => {
    const [l] = await db.select().from(listings).limit(1);
    await saveCheck(db, l.id, '2026-12-17', 'x', { ok: true, adapter: 'jsonld', priceCents: 30900.5, currency: 'UYU', stock: 'unknown' });
    expect((await rows())[0]).toMatchObject({ ok: false, error: 'parse' });
  });

  test('a DB error on one listing does not stop the run; run row is closed', async () => {
    const [devoto] = await db.select().from(listings).where(eq(listings.store, 'devoto'));
    // Make every insert for that one listing fail, like a transient DB error would.
    await db.run(sql.raw(`create trigger boom before insert on price_checks when new.listing_id = ${devoto.id} begin select raise(abort, 'boom'); end`));
    const s = await runScrape({ db, client: client().client, now: at('2026-12-17T09:00:00Z') });
    expect(s).toMatchObject({ ok: 2, failed: 1, byError: { db: 1 } });
    const [run] = await db.select().from(scrapeRuns);
    expect(run).toMatchObject({ okCount: 2, failCount: 1 });
    expect(run.finishedAt).not.toBeNull();
  });

  test('DB refuses unknown stores and non-integer prices', async () => {
    const [p] = await db.select().from(products).limit(1);
    await expect((async () => db.insert(listings).values({ productId: p.id, store: 'discoo' as 'disco', ref: 'x/1' }))()).rejects.toThrow();
    const [l] = await db.select().from(listings).limit(1);
    await expect((async () => db.insert(priceChecks).values({ listingId: l.id, checkedOn: '2026-12-20', checkedAt: 'x', adapter: 'jsonld', ok: true, priceCents: 30900.5 as number, currency: 'UYU' }))()).rejects.toThrow();
  });

  test('a later ok result replaces an earlier failure of the same day', async () => {
    const down = client({ 'www.disco.com.uy': () => new Response('', { status: 500 }) });
    await runScrape({ db, client: down.client, now: at('2026-12-17T09:00:00Z') });
    expect((await rows())[0]).toMatchObject({ ok: false, error: 'http', priceCents: null });
    await runScrape({ db, client: client().client, now: at('2026-12-17T10:00:00Z') });
    expect((await rows())[0]).toMatchObject({ ok: true, priceCents: 30900, error: null });
  });

  test('blocked store: its other listings are recorded as blocked without new requests', async () => {
    const [p2] = await db.insert(products).values({ name: 'Yerba', ean: '7730241003654' }).returning();
    await db.insert(listings).values({ productId: p2.id, store: 'disco', ref: 'yerba-canarias-1-kg/649007' });
    const blocked = client({ 'www.disco.com.uy': () => new Response('', { status: 403 }) });
    const s = await runScrape({ db, client: blocked.client, now: at('2026-12-17T09:00:00Z') });
    expect(s.byError).toEqual({ blocked: 2 });
    expect(blocked.calls.filter((c) => c.includes('disco.com.uy/product/'))).toHaveLength(1);
    expect(s.ok).toBe(2); // devoto + eldorado unaffected
  });

  test('Montevideo date: 01:30 UTC is still the previous day', async () => {
    const s = await runScrape({ db, client: client().client, now: at('2026-12-18T01:30:00Z') });
    expect(s.checkedOn).toBe('2026-12-17');
  });

  test('inactive listings are skipped', async () => {
    await db.update(listings).set({ active: false }).where(eq(listings.store, 'eldorado'));
    const s = await runScrape({ db, client: client().client, now: at('2026-12-17T09:00:00Z') });
    expect(s.ok).toBe(2);
  });

  test('DB rejects an ok row without price and a failed row without error', async () => {
    const [l] = await db.select().from(listings).limit(1);
    const base = { listingId: l.id, checkedOn: '2026-12-17', checkedAt: 'x', adapter: 'jsonld' };
    await expect((async () => db.insert(priceChecks).values({ ...base, ok: true, priceCents: null, currency: 'UYU' }))()).rejects.toThrow();
    await expect((async () => db.insert(priceChecks).values({ ...base, ok: false, error: null }))()).rejects.toThrow();
    await saveCheck(db, l.id, '2026-12-17', 'x', { ok: false, adapter: 'jsonld', error: 'timeout', detail: 'y'.repeat(1000) });
    expect((await rows())[0].detail).toHaveLength(300);
  });
});

describe('check now in batches', () => {
  async function twoMoreDisco() {
    for (const n of [1, 2]) {
      const [p] = await db.insert(products).values({ name: `Extra ${n}` }).returning();
      await db.insert(listings).values({ productId: p.id, store: 'disco', ref: `extra-${n}/${n}` });
    }
  }
  const step = (c: ReturnType<typeof client>, time: string, since = '2026-12-17T15:00:00.000Z') =>
    checkNow(db, c.client, null, at(time), { maxPerStore: 1, attemptedSince: since });

  test('a few per store each time; a failure is not asked again in the same run', async () => {
    await twoMoreDisco();
    const c = client({ 'www.devoto.com.uy': () => new Response('', { status: 404 }) });
    expect(await step(c, '2026-12-17T15:00:00Z')).toMatchObject({ ok: 2, failed: 1, remaining: 2 });
    expect(await step(c, '2026-12-17T15:00:30Z')).toMatchObject({ ok: 1, failed: 0, skipped: 2, remaining: 1 });
    expect(await step(c, '2026-12-17T15:01:00Z')).toMatchObject({ ok: 1, remaining: 0 });
    expect(c.calls.filter((u) => u.includes('devoto') && !u.endsWith('/robots.txt'))).toHaveLength(1);
  });

  test('a store that blocked is not contacted by a later batch, even with another client', async () => {
    await twoMoreDisco();
    const blocking = { 'www.disco.com.uy': () => new Response('', { status: 429 }) };
    expect((await step(client(blocking), '2026-12-17T15:00:00Z')).remaining).toBe(2);
    const later = client(blocking);
    expect(await step(later, '2026-12-17T15:00:30Z')).toMatchObject({ failed: 2, remaining: 0, byError: { blocked: 2 } });
    expect(later.calls.filter((u) => u.includes('disco'))).toEqual([]);
  });

  test('crossing midnight keeps what was tried and who blocked', async () => {
    await twoMoreDisco();
    const blocking = { 'www.disco.com.uy': () => new Response('', { status: 429 }) };
    const since = '2026-12-18T02:59:00.000Z'; // 23:59 in Montevideo
    await step(client(blocking), '2026-12-18T02:59:10Z', since);
    const later = client(blocking);
    await step(later, '2026-12-18T03:00:10Z', since);
    expect(later.calls).toEqual([]); // devoto and El Dorado were already read, Disco said no
  });
});
