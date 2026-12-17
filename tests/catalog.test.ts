import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { catalog } from '../src/db/schema';
import { compactOf, fetchStoreRefs, parseProductRefs, parseSitemapIndex, queryWords, saveCatalog, searchCatalog } from '../src/lib/catalog';
import { PoliteClient, type FetchLike } from '../src/lib/polite-client';

const O = 'https://www.disco.com.uy';
const urlset = (...paths: string[]) =>
  `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>${p.startsWith('http') ? p : O + p}</loc></url>`).join('')}</urlset>`;

describe('sitemap parsing', () => {
  test('index: same-origin sub-sitemaps only', () => {
    const xml = `<sitemapindex><sitemap><loc>${O}/sitemap-1.xml</loc></sitemap><sitemap><loc>https://evil.example/s.xml</loc></sitemap></sitemapindex>`;
    expect(parseSitemapIndex(xml, O)).toEqual([`${O}/sitemap-1.xml`]);
    expect(parseSitemapIndex(urlset('/product/a/1'), O)).toEqual([]);
  });
  test('product refs: valid "/product/<slug>/<id>" on the same origin', () => {
    const xml = urlset('/product/arroz-patna-green-chef-1-kg/521120', '/product/tortuga-rellena-1-un./100001/', '/products/category/9', '/product/..%2F..%2Fx/1', 'https://evil.example/product/a/1', '/product/bad%/1');
    expect(parseProductRefs(xml, O)).toEqual(['arroz-patna-green-chef-1-kg/521120', 'tortuga-rellena-1-un./100001']);
  });
  test('search words and compact names match "1kg" with "1-kg", accents ignored', () => {
    expect(queryWords('  Arroz  CHEF 1kg ')).toEqual(['arroz', 'chef', '1kg']);
    expect(queryWords('azúcar %_ x')).toEqual(['azucar', 'x']);
    expect(compactOf('arroz-patna-green-chef-1-kg/521120')).toBe('arrozpatnagreenchef1kg');
  });
});

describe('catalog in the DB', () => {
  let dir: string;
  let db: Db;
  let close: () => void;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'monitor-precios-catalog-'));
    const created = createDb(`file:${join(dir, 'test.db')}`);
    db = created.db;
    close = () => created.client.close();
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  });
  afterEach(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('refresh: flags per store; a store that failed keeps its flags and nothing is deleted', async () => {
    await saveCatalog(db, { disco: new Set(['a-1-kg/1', 'b/2']), devoto: new Set(['a-1-kg/1']), geant: new Set(['b/2']) }, '2026-12-10');
    let r = await saveCatalog(db, { disco: new Set(['a-1-kg/1']), geant: new Set() }, '2026-12-17'); // devoto failed
    expect(r.deleted).toBe(0);
    let rows = await db.select().from(catalog).orderBy(asc(catalog.ref));
    expect(rows.map((x) => [x.ref, x.inDisco, x.inDevoto, x.inGeant])).toEqual([
      ['a-1-kg/1', true, true, false],
      ['b/2', true, false, true], // not refreshed today: old flags stay
    ]);
    r = await saveCatalog(db, { disco: new Set(['a-1-kg/1']), devoto: new Set(), geant: new Set() }, '2026-12-24');
    expect(r.deleted).toBe(1); // all three read: gone from every store → deleted
    rows = await db.select().from(catalog);
    expect(rows.map((x) => [x.ref, x.inDevoto])).toEqual([['a-1-kg/1', false]]);
  });

  test('search: every word must match, shortest names first, per store, capped', async () => {
    await saveCatalog(db, { disco: new Set(['arroz-patna-green-chef-5-kg/472320', 'arroz-patna-green-chef-1-kg/521120', 'arroz-integral-green-chef-1-kg/981498', 'fideos-chef/1']), devoto: new Set(), geant: new Set() }, '2026-12-17');
    const hits = await searchCatalog(db, 'disco', 'arroz chef 1 kg');
    expect(hits.map((h) => h.ref)).toEqual(['arroz-patna-green-chef-1-kg/521120', 'arroz-integral-green-chef-1-kg/981498']);
    expect(await searchCatalog(db, 'devoto', 'arroz')).toEqual([]);
    expect(await searchCatalog(db, 'disco', '%')).toEqual([]);
    expect(await searchCatalog(db, 'disco', 'chef', 1)).toHaveLength(1);
  });

  test('fetchStoreRefs reads the index and every sub-sitemap; any failure → null', async () => {
    const pages: Record<string, Response | (() => Response)> = {
      [`${O}/robots.txt`]: new Response('', { status: 404 }),
      [`${O}/sitemap.xml`]: new Response(`<sitemapindex><sitemap><loc>${O}/sitemap-1.xml</loc></sitemap><sitemap><loc>${O}/sitemap-2.xml</loc></sitemap></sitemapindex>`),
      [`${O}/sitemap-1.xml`]: new Response(urlset('/product/a/1')),
      [`${O}/sitemap-2.xml`]: new Response(urlset('/product/b/2')),
    };
    const fetch: FetchLike = async (url) => (pages[url] as Response | undefined)?.clone() ?? new Response('', { status: 404 });
    const refs = await fetchStoreRefs(new PoliteClient({ fetch, minDelayMs: 0 }), 'disco');
    expect([...refs!].sort()).toEqual(['a/1', 'b/2']);
    pages[`${O}/sitemap-2.xml`] = new Response('', { status: 503 });
    expect(await fetchStoreRefs(new PoliteClient({ fetch, minDelayMs: 0 }), 'disco')).toBeNull();
  });
});
