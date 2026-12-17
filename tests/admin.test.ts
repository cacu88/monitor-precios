import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { listings, loginFailures, products } from '../src/db/schema';
import { loadAdminList } from '../src/lib/queries';
import { setListingActive } from '../src/lib/admin';
import { addListing, createProduct, createProductWithListings, findSimilar, InputError, parseOwnPrice, parseRefInput, previewListing, searchStore } from '../src/lib/admin';
import { createSession, isValidSession, loginSucceeded, MAX_FAILURES, passwordMatches, startLoginAttempt, adminPassword } from '../src/lib/auth';
import { PoliteClient, type FetchLike } from '../src/lib/polite-client';
import { safePageUrl } from '../src/lib/stores';
import { saveCatalog } from '../src/lib/catalog';

const fixture = (name: string) => Bun.file(new URL(`../fixtures/${name}`, import.meta.url)).text();

let dir: string;
let db: Db;
let close: () => void;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-admin-'));
  const created = createDb(`file:${join(dir, 'test.db')}`);
  db = created.db;
  close = () => created.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe('input parsing', () => {
  test('own price: comma decimals, thousands dots, never a dot decimal', () => {
    expect(parseOwnPrice('198')).toBe(19800);
    expect(parseOwnPrice('109,90')).toBe(10990);
    expect(parseOwnPrice('$ 1.250')).toBe(125000);
    expect(parseOwnPrice('')).toBeNull();
    for (const bad of ['109.90', '12.5', '-5', 'abc', '198 200', '0']) expect(() => parseOwnPrice(bad)).toThrow(InputError);
  });

  test('store refs: links of the right store, barcodes, Woo ids', () => {
    expect(parseRefInput('disco', 'https://www.disco.com.uy/product/yerba-canarias-1-kg/123?utm=x')).toBe('yerba-canarias-1-kg/123');
    expect(parseRefInput('disco', 'https://www.disco.com.uy/product/yerba-canarias-1-kg/123/')).toBe('yerba-canarias-1-kg/123');
    expect(parseRefInput('disco', ' yerba-canarias-1-kg/123 ')).toBe('yerba-canarias-1-kg/123');
  });

  test('store refs: rejections', () => {
    expect(() => parseRefInput('disco', 'https://www.devoto.com.uy/product/x/1')).toThrow(/no es de Disco/);
    expect(() => parseRefInput('disco', 'https://www.disco.com.uy/otra/x/1')).toThrow(InputError);
    expect(() => parseRefInput('disco', '  ')).toThrow(/tocá "Usar"/); // empty field: say what to do
    expect(() => parseRefInput('revoltijo', '')).toThrow(/tocá "Usar"/);
    expect(() => parseRefInput('disco', 'https://www.disco.com.uy/product/..%2F..%2Fadmin/1')).toThrow(InputError);
    expect(() => parseRefInput('disco', 'javascript:alert(1)')).toThrow(InputError);
    expect(() => parseRefInput('disco', 'https://www.disco.com.uy/product/100%/1')).toThrow(InputError); // bad escape: no URIError/500
    for (const bad of ['..%2F..%2Fadmin/1', 'https://www.disco.com.uy/product/..%252F..%252Fadmin/1', 'yerba/1?x=1', 'yerba/1#a', 'a\\b/1']) {
      expect(() => parseRefInput('disco', bad)).toThrow(InputError);
    }
    expect(parseRefInput('eldorado', '', '7730241003654')).toBe('7730241003654');
    expect(() => parseRefInput('eldorado', '7730241003655')).toThrow(/Código de barras/);
    expect(() => parseRefInput('eldorado', '')).toThrow(InputError);
    expect(parseRefInput('revoltijo', ' 23407 ')).toBe('23407');
    expect(() => parseRefInput('revoltijo', 'yerba')).toThrow(/Buscar/);
  });

  test('page URLs only from the store itself, https', () => {
    expect(safePageUrl('revoltijo', 'https://www.elrevoltijo.com.uy/producto/x/')).toBe('https://www.elrevoltijo.com.uy/producto/x/');
    expect(safePageUrl('revoltijo', 'javascript:alert(1)')).toBeNull();
    expect(safePageUrl('revoltijo', 'https://evil.example/x')).toBeNull();
    expect(safePageUrl('revoltijo', 'http://www.elrevoltijo.com.uy/x')).toBeNull();
  });
});

describe('products and listings', () => {
  test('create, duplicate barcode, add listing, duplicates rejected', async () => {
    const id = await createProduct(db, form({ name: 'Yerba', ean: '7730241003654', myPrice: '198' }));
    expect(id).toBeGreaterThan(0);
    await expect(createProduct(db, form({ name: 'Otra', ean: '7730241003654', myPrice: '' }))).rejects.toThrow(/Ya hay un producto/);
    await expect(createProduct(db, form({ name: 'Y', ean: '', myPrice: '' }))).rejects.toThrow(/corto/);

    await addListing(db, id, form({ store: 'eldorado', ref: '', pageUrl: 'javascript:alert(1)' }));
    const [l] = await db.select().from(listings).where(eq(listings.productId, id));
    expect(l).toMatchObject({ store: 'eldorado', ref: '7730241003654', pageUrl: null });
    await expect(addListing(db, id, form({ store: 'eldorado', ref: '' }))).rejects.toThrow(/ya tiene El Dorado/);
    await expect(addListing(db, id, form({ store: 'nope', ref: '1' }))).rejects.toThrow(/Elegí una tienda/);
    await expect(addListing(db, 999, form({ store: 'disco', ref: 'a/1' }))).rejects.toThrow(/ya no existe/);
    const [p] = await db.select().from(products).where(eq(products.id, id));
    expect(p.myPriceCents).toBe(19800);
    await setListingActive(db, id, l.id, false);
    expect((await loadAdminList(db)).find((r) => r.id === id)?.stores).toBe(1); // paused still counted
  });
});

describe('preview and search (fake stores, no network)', () => {
  const client = (body: string, status = 200) => {
    const fetch: FetchLike = async (url) => (url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response(body, { status }));
    return new PoliteClient({ fetch, minDelayMs: 0 });
  };

  test('preview reads price, name and the store page', async () => {
    const r = await previewListing(client(await fixture('revoltijo-search.json')), 'revoltijo', '23407', null);
    expect(r).toMatchObject({ ok: true, ref: '23407', priceCents: 2800, stock: 'in' });
    expect(r.ok && r.url).toContain('https://www.elrevoltijo.com.uy/');
  });

  test('preview: bad input and store errors become messages', async () => {
    expect(await previewListing(client('x'), 'revoltijo', 'yerba', null)).toMatchObject({ ok: false, ref: null });
    expect(await previewListing(client('', 404), 'revoltijo', '1', null)).toMatchObject({ ok: false, message: 'El Revoltijo no tiene ese producto.' });
    expect(await previewListing(client('', 403), 'disco', 'a/1', null)).toMatchObject({ ok: false, message: expect.stringContaining('Podés agregarla igual') });
  });

  test('El Revoltijo search: ids, malformed hits skipped, short terms rejected', async () => {
    const hits = await searchStore(client(await fixture('revoltijo-search.json')), db, 'revoltijo', 'arroz');
    expect(hits.find((h) => h.ref === '23407')).toMatchObject({ priceCents: 2800, inStock: true });
    expect(await searchStore(client(JSON.stringify([{ id: 'x' }])), db, 'revoltijo', 'arroz')).toEqual([]);
    await expect(searchStore(client('[]'), db, 'revoltijo', 'ar')).rejects.toThrow(/3 letras/);

    // Its own search misses "pure puritas"; one retry with the longest word, filtered by every word.
    const item = (id: number, name: string) => ({ id, name, prices: { price: '3500', currency_code: 'UYU', currency_minor_unit: 2 }, is_in_stock: true });
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
      urls.push(url);
      const wide = url.includes('search=puritas&');
      return Response.json(wide ? [item(1, 'SALSA BLANCA PURITAS 75 GRS.'), item(2, 'PURE DE PAPAS PURITAS 125 GRS. (2039)')] : []);
    };
    const retried = await searchStore(new PoliteClient({ fetch, minDelayMs: 0 }), db, 'revoltijo', 'Puré de papa Puritas');
    expect(retried.map((h) => h.ref)).toEqual(['2']);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('per_page=50');
    urls.length = 0;
    expect(await searchStore(new PoliteClient({ fetch, minDelayMs: 0 }), db, 'revoltijo', 'puritas')).toHaveLength(2);
    expect(urls).toHaveLength(1); // one word that finds something: no retry
  });

  test('El Dorado search returns barcodes as refs, with price and stock', async () => {
    const hits = await searchStore(client(await fixture('eldorado-text-search.json')), db, 'eldorado', 'arroz green chef');
    expect(hits.find((h) => h.ref === '7730114400016')).toMatchObject({ name: 'Arroz Green Chef 1 Kg', priceCents: 6700, inStock: true, note: 'código 7730114400016' });
    await expect(searchStore(client('', 403), db, 'eldorado', 'arroz')).rejects.toThrow(/no responde a este servidor/);
  });

  test('Disco search uses our catalog copy and never calls the store', async () => {
    let calls = 0;
    const spy = new PoliteClient({ fetch: async () => (calls++, new Response('', { status: 500 })), minDelayMs: 0 });
    await expect(searchStore(spy, db, 'disco', 'arroz')).rejects.toThrow(/todavía no se cargó/);
    await saveCatalog(db, { disco: new Set(['arroz-patna-green-chef-1-kg/521120']), devoto: new Set(['arroz-patna-green-chef-1-kg/521120']), geant: new Set() }, '2026-12-17');
    const hits = await searchStore(spy, db, 'disco', 'Arroz chef 1kg');
    expect(hits).toEqual([{ ref: 'arroz-patna-green-chef-1-kg/521120', name: 'Arroz patna green chef 1 kg', priceCents: null, currency: 'UYU', inStock: null, note: 'también en Devoto' }]);
    expect(await searchStore(spy, db, 'geant', 'arroz chef')).toEqual([]); // not listed by Geant
    expect(calls).toBe(0);
  });

  test('adding a store fills a missing product barcode from the preview, never overwrites', async () => {
    const id = await createProduct(db, form({ name: 'Arroz Green Chef 1 kg', ean: '', myPrice: '54' }));
    await addListing(db, id, form({ store: 'disco', ref: 'arroz-patna-green-chef-1-kg/521120', gtin: '07730114400016' }));
    const [p] = await db.select().from(products).where(eq(products.id, id));
    expect(p.ean).toBe('7730114400016');
    await addListing(db, id, form({ store: 'devoto', ref: 'arroz-patna-green-chef-1-kg/521120', gtin: '7730241003654' }));
    const [again] = await db.select().from(products).where(eq(products.id, id));
    expect(again.ean).toBe('7730114400016');
    const other = await createProduct(db, form({ name: 'Otro', ean: '', myPrice: '' }));
    await addListing(db, other, form({ store: 'geant', ref: 'x/1', gtin: '7730114400016' })); // barcode taken: listing still added
    const [o] = await db.select().from(products).where(eq(products.id, other));
    expect(o.ean).toBeNull();
  });
});

describe('auth', () => {
  test('password: missing or short = admin disabled', () => {
    expect(adminPassword(undefined)).toBeNull();
    expect(adminPassword('short')).toBeNull();
    expect(adminPassword('long-enough-pass')).toBe('long-enough-pass');
    expect(passwordMatches('a', 'a')).toBe(true);
    expect(passwordMatches('a', 'b')).toBe(false);
  });

  test('signed session: valid, expired, tampered, other password', () => {
    const pw = 'long-enough-pass';
    const now = Date.parse('2026-12-17T12:00:00Z');
    const s = createSession(pw, now);
    expect(isValidSession(s, pw, now + 1000)).toBe(true);
    expect(isValidSession(s, pw, now + 8 * 86_400_000)).toBe(false);
    expect(isValidSession(s, 'another-password', now)).toBe(false);
    expect(isValidSession(s.replace(/^\d/, '9'), pw, now)).toBe(false);
    expect(isValidSession(s, null, now)).toBe(false);
    expect(isValidSession(undefined, pw, now)).toBe(false);
  });

  test('lockout per IP after MAX_FAILURES, success frees its slot, other IPs unaffected', async () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    for (let i = 0; i < MAX_FAILURES; i++) expect(await startLoginAttempt(db, '1.1.1.1', now)).not.toBeNull();
    expect(await startLoginAttempt(db, '1.1.1.1', now)).toBeNull();
    expect(await startLoginAttempt(db, '2.2.2.2', now)).not.toBeNull();
    expect(await startLoginAttempt(db, '1.1.1.1', now + 16 * 60_000)).not.toBeNull(); // lock expired
    const id = (await startLoginAttempt(db, '3.3.3.3', now))!;
    await loginSucceeded(db, id);
    for (let i = 0; i < MAX_FAILURES; i++) await startLoginAttempt(db, '3.3.3.3', now);
    expect(await startLoginAttempt(db, '3.3.3.3', now)).toBeNull();
  });

  test('attempts while locked leave no rows: the lock ends 15 min after the real failures', async () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    for (let i = 0; i < MAX_FAILURES; i++) await startLoginAttempt(db, '4.4.4.4', now);
    for (let i = 0; i < 10; i++) expect(await startLoginAttempt(db, '4.4.4.4', now + 10 * 60_000)).toBeNull();
    expect((await db.select().from(loginFailures)).length).toBe(MAX_FAILURES);
    expect(await startLoginAttempt(db, '4.4.4.4', now + 16 * 60_000)).not.toBeNull();
  });
});

describe('one-step new product', () => {
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  test('type: given, or the first word of the name', async () => {
    const f = (o: Record<string, string>) => { const x = new FormData(); for (const [k, v] of Object.entries(o)) x.set(k, v); return x; };
    const a = await createProduct(db, f({ name: 'Fideos Puritas tirabuzón 1 kg' }));
    const b = await createProduct(db, f({ name: 'Tallarines Adria 500 g', kind: 'Fideos' }));
    const kinds = Object.fromEntries((await db.select().from(products)).map((p) => [p.id, p.kind]));
    expect([kinds[a], kinds[b]]).toEqual(['Fideos', 'Fideos']);
  });

  test('creates product + stores together, barcode from the store; warns about similar ones', async () => {

    const id = await createProductWithListings(db, form({
      name: 'Arroz Chef 1 kg', myPrice: '55',
      listings: JSON.stringify([
        { store: 'disco', ref: 'arroz-patna-green-chef-1-kg/521120', pageUrl: 'https://www.disco.com.uy/x/p', gtin: '7730114400016' },
        { store: 'revoltijo', ref: '23409', pageUrl: 'https://evil.example/x' },
      ]),
    }));
    const [p] = await db.select().from(products).where(eq(products.id, id));
    expect(p.ean).toBe('7730114400016');
    const ls = await db.select().from(listings).where(eq(listings.productId, id));
    expect(ls.map((l) => l.store).sort()).toEqual(['disco', 'revoltijo']);
    expect(ls.find((l) => l.store === 'revoltijo')!.pageUrl).toBeNull(); // other origins are dropped

    expect((await findSimilar(db, 'Otro nombre', '7730114400016'))[0]).toMatchObject({ id, reason: 'barcode' });
    expect((await findSimilar(db, 'ARROZ GREEN CHEF 1 KG', null))[0]).toMatchObject({ id, reason: 'name' });
    expect(await findSimilar(db, 'Arroz Chef 500 g', null)).toEqual([]); // other size: not a duplicate
    for (const n of ['Arroz Chef 1 kg A', 'Arroz Chef 1 kg B', 'Arroz Chef 1 kg C', 'Arroz Chef 1 kg D', 'Arroz Chef 1 kg E']) await createProduct(db, form({ name: n }));
    const [first] = await findSimilar(db, 'Arroz Chef 1 kg', '7730114400016');
    expect(first).toMatchObject({ id, reason: 'barcode' }); // barcode match never cut by name matches
  });
  test('all or nothing: a store that fails leaves no product behind', async () => {

    await createProductWithListings(db, form({ name: 'Uno', listings: JSON.stringify([{ store: 'revoltijo', ref: '1' }]) }));
    const before = (await db.select().from(products)).length;
    await expect(
      createProductWithListings(db, form({ name: 'Dos', listings: JSON.stringify([{ store: 'disco', ref: 'a/2' }, { store: 'revoltijo', ref: '1' }]) })),
    ).rejects.toThrow(InputError);
    expect((await db.select().from(products)).length).toBe(before);
  });
  test('rejects bad payloads', async () => {

    for (const listings of ['nope', '[]', JSON.stringify([{ store: 'amazon', ref: '1' }]), JSON.stringify([{ store: 'disco', ref: '' }]), JSON.stringify([{ store: 'disco', ref: 'a/1' }, { store: 'disco', ref: 'b/2' }])]) {
      await expect(createProductWithListings(db, form({ name: 'X', listings }))).rejects.toThrow(InputError);
    }
  });
});
