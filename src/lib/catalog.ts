import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { catalog } from '../db/schema';
import type { PoliteClient } from './polite-client';
import { STORES, type StoreId } from './stores';

// Name search for Disco/Devoto/Geant. They have no server-side search, but they publish every
// product URL in their sitemaps ("/product/<slug>/<id>", same ref in the three chains) and the
// slug is the product name. A weekly job stores the refs; the admin searches them in the DB.

export const CATALOG_STORES = ['disco', 'devoto', 'geant'] as const satisfies readonly StoreId[];
export type CatalogStore = (typeof CATALOG_STORES)[number];
const FLAG = { disco: catalog.inDisco, devoto: catalog.inDevoto, geant: catalog.inGeant } as const;

const SITEMAP_MAX_BYTES = 15_000_000; // Disco's sitemap-1.xml is ~7.4 MB
const MAX_SITEMAPS = 10;
const REF = /^[a-z0-9][a-z0-9.'-]*\/\d+$/i; // same rule as listingUrl()

const locs = (xml: string) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

/** Sub-sitemaps of a sitemap index, only on the same origin. */
export function parseSitemapIndex(xml: string, origin: string): string[] {
  if (!/<sitemapindex[\s>]/.test(xml)) return [];
  return locs(xml).filter((u) => URL.canParse(u) && new URL(u).origin === origin).slice(0, MAX_SITEMAPS);
}

/** "<slug>/<id>" refs of the product URLs in a urlset sitemap (other pages ignored). */
export function parseProductRefs(xml: string, origin: string): string[] {
  const refs: string[] = [];
  for (const u of locs(xml)) {
    if (!URL.canParse(u)) continue;
    const url = new URL(u);
    if (url.origin !== origin) continue;
    const m = /^\/product\/([^/]+\/\d+)\/?$/.exec(url.pathname);
    if (!m) continue;
    let ref: string;
    try {
      ref = decodeURIComponent(m[1]);
    } catch {
      continue;
    }
    if (REF.test(ref) && !ref.includes('..')) refs.push(ref);
  }
  return refs;
}

/** Lowercase, no accents, letters and digits only: "Arroz Chef 1 kg" → words, slug → compact. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const compactOf = (ref: string) => fold(ref.split('/')[0]).replace(/[^a-z0-9]/g, '');
export function queryWords(term: string): string[] {
  return fold(term)
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .slice(0, 6);
}

/** Every product ref a store lists in its sitemaps; null if the store couldn't be read. */
export async function fetchStoreRefs(client: PoliteClient, store: CatalogStore, log: (l: string) => void = () => {}): Promise<Set<string> | null> {
  const origin = STORES[store].origin;
  const index = await client.get(`${origin}/sitemap.xml`, 'application/xml,text/xml', { maxBytes: SITEMAP_MAX_BYTES });
  if (!index.ok) {
    log(`${store}: sitemap.xml ${index.error}${index.detail ? ` (${index.detail})` : ''}`);
    return null;
  }
  const subs = parseSitemapIndex(index.body, origin);
  const refs = new Set(parseProductRefs(index.body, origin)); // a plain urlset works too
  for (const u of subs) {
    const r = await client.get(u, 'application/xml,text/xml', { maxBytes: SITEMAP_MAX_BYTES });
    if (!r.ok) {
      log(`${store}: ${u} ${r.error}`);
      return null; // a partial list would hide products: keep last week's instead
    }
    for (const ref of parseProductRefs(r.body, origin)) refs.add(ref);
  }
  log(`${store}: ${refs.size} products from ${subs.length || 1} sitemap(s)`);
  return refs;
}

/**
 * Upserts what each store listed today. Products no store listed today are deleted only when all
 * three stores were read (a store that failed keeps its previous flags).
 */
export async function saveCatalog(db: Db, lists: Partial<Record<CatalogStore, Set<string>>>, today: string): Promise<{ saved: number; deleted: number }> {
  const all = new Set<string>();
  for (const s of CATALOG_STORES) lists[s]?.forEach((r) => all.add(r));
  const refs = [...all];
  for (let i = 0; i < refs.length; i += 500) {
    const rows = refs.slice(i, i + 500).map((ref) => ({
      ref,
      compact: compactOf(ref),
      inDisco: lists.disco?.has(ref) ?? false,
      inDevoto: lists.devoto?.has(ref) ?? false,
      inGeant: lists.geant?.has(ref) ?? false,
      seenOn: today,
    }));
    // A store not read today keeps its old flag (excluded.* = today's value, column = old one).
    const keep = (s: CatalogStore, col: string) => (lists[s] ? sql.raw(`excluded.${col}`) : sql.raw(col));
    await db
      .insert(catalog)
      .values(rows)
      .onConflictDoUpdate({
        target: catalog.ref,
        set: { inDisco: keep('disco', 'in_disco'), inDevoto: keep('devoto', 'in_devoto'), inGeant: keep('geant', 'in_geant'), seenOn: today },
      });
  }
  let deleted = 0;
  if (CATALOG_STORES.every((s) => lists[s])) {
    const gone = await db.delete(catalog).where(lt(catalog.seenOn, today)).returning({ ref: catalog.ref });
    deleted = gone.length;
  }
  return { saved: refs.length, deleted };
}

export type CatalogHit = { ref: string; name: string; stores: CatalogStore[] };

/** "arroz-patna-green-chef-1-kg/521120" → "Arroz patna green chef 1 kg". */
export function nameOf(ref: string): string {
  const s = ref.split('/')[0].replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Every word must appear in the name; shortest names first (closest to what was typed). */
export async function searchCatalog(db: Db, store: CatalogStore, term: string, limit = 15): Promise<CatalogHit[]> {
  const words = queryWords(term);
  if (!words.length) return [];
  const rows = await db
    .select()
    .from(catalog)
    .where(and(eq(FLAG[store], true), ...words.map((w) => sql`${catalog.compact} like ${'%' + w + '%'}`)))
    .orderBy(sql`length(${catalog.compact})`, asc(catalog.ref))
    .limit(limit);
  return rows.map((r) => ({
    ref: r.ref,
    name: nameOf(r.ref),
    stores: CATALOG_STORES.filter((s) => (s === 'disco' ? r.inDisco : s === 'devoto' ? r.inDevoto : r.inGeant)),
  }));
}
