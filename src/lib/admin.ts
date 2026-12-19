import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { listings, products, scrapeRuns } from '../db/schema';
import { runScrape, type ScrapeSummary } from './scrape';
import { computeAlerts, queueAlerts } from './alert-run';
import { guessKind, nameSimilarity, parseSize, sameSize } from './sizes';
import { normalizeGtin } from './gtin';
import { minorUnitsToCents, parseUyPrice } from './money';
import type { PoliteClient } from './polite-client';
import { checkListing, isStoreId, listingUrl, safePageUrl, STORES, type StoreId } from './stores';
import { wooSearchUrl } from './adapters/woocommerce';
import { parseVtexHits, vtexTextSearchUrl } from './adapters/vtex';
import { catalog } from '../db/schema';
import { searchCatalog, type CatalogStore, queryWords } from './catalog';
import type { CheckResult } from './types';

/** Shown to the owner as is (Spanish). */
export class InputError extends Error {}

/** "198", "109,90", "$ 1.250" → cents. Dots only as thousands separators (no "109.90"). */
export function parseOwnPrice(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  if (!/^(\$\s*)?(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(t)) throw new InputError('Precio inválido: escribilo como 198 o 109,90');
  try {
    return parseUyPrice(t).cents;
  } catch {
    throw new InputError('Precio fuera de rango');
  }
}

/**
 * What the owner types for a store → the listing ref (see stores.ts):
 * - Disco/Devoto/Geant: the product link from that store (or "slug/id")
 * - El Dorado: the barcode (empty = the product's own barcode)
 * - El Revoltijo: the product id (found with "Buscar")
 */
export function parseRefInput(store: StoreId, raw: string, productEan: string | null = null): string {
  const s = STORES[store];
  let ref = raw.trim();
  if (!ref && s.adapter !== 'vtex') {
    throw new InputError('Falta el producto: buscalo por nombre y tocá "Usar" en el resultado, o pegá el link.');
  }
  if (s.adapter === 'jsonld') {
    if (/^https?:\/\//i.test(ref)) {
      let u: URL;
      try {
        u = new URL(ref);
      } catch {
        throw new InputError('Link inválido');
      }
      if (u.host !== new URL(s.origin).host) throw new InputError(`Ese link no es de ${s.name}`);
      const m = /^\/product\/(.+?)\/?$/.exec(u.pathname);
      if (!m) throw new InputError(`Pegá el link de un producto de ${s.name} (…/product/…)`);
      try {
        ref = decodeURIComponent(m[1]);
      } catch {
        throw new InputError('Link inválido');
      }
    }
  } else if (s.adapter === 'vtex') {
    const ean = normalizeGtin(ref || productEan || '');
    if (!ean) throw new InputError('Código de barras inválido');
    ref = ean;
  } else if (!/^\d+$/.test(ref)) {
    throw new InputError('Escribí el número de producto (usá Buscar)');
  }
  try {
    listingUrl(store, ref);
  } catch {
    throw new InputError(`No reconozco ese producto de ${s.name}`);
  }
  return ref;
}

const ProductInput = z.object({
  name: z.string().trim().min(2, 'Nombre muy corto').max(120, 'Nombre muy largo'),
  ean: z.string().trim().max(20),
  myPrice: z.string().max(20),
  kind: z.string().trim().max(40, 'Tipo muy largo'),
});

export function parseProductForm(form: FormData) {
  const p = ProductInput.safeParse({ name: form.get('name') ?? '', ean: form.get('ean') ?? '', myPrice: form.get('myPrice') ?? '', kind: form.get('kind') ?? '' });
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'Datos inválidos');
  const ean = p.data.ean ? normalizeGtin(p.data.ean) : null;
  if (p.data.ean && !ean) throw new InputError('Código de barras inválido');
  // Empty type: the first word of the name ("Fideos …" → "Fideos"), editable later.
  return { name: p.data.name, ean, myPriceCents: parseOwnPrice(p.data.myPrice), kind: p.data.kind || guessKind(p.data.name) || null };
}

const isUnique = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message) + String((e as { cause?: Error })?.cause?.message));

export async function createProduct(db: Db, form: FormData): Promise<number> {
  const data = parseProductForm(form);
  try {
    const [row] = await db.insert(products).values(data).returning({ id: products.id });
    return row.id;
  } catch (e) {
    if (isUnique(e)) throw new InputError('Ya hay un producto con ese código de barras');
    throw e;
  }
}

export async function updateProduct(db: Db, id: number, form: FormData): Promise<void> {
  const data = parseProductForm(form);
  try {
    await db.update(products).set(data).where(eq(products.id, id));
  } catch (e) {
    if (isUnique(e)) throw new InputError('Ya hay un producto con ese código de barras');
    throw e;
  }
}

export async function deleteProduct(db: Db, id: number): Promise<void> {
  await db.delete(products).where(eq(products.id, id)); // listings/checks/alerts cascade
}

export async function addListing(db: Db, productId: number, form: FormData): Promise<void> {
  const store = String(form.get('store') ?? '');
  if (!isStoreId(store)) throw new InputError('Elegí una tienda');
  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (!product) throw new InputError('Ese producto ya no existe');
  const ref = parseRefInput(store, String(form.get('ref') ?? ''), product.ean);
  const pageUrl = safePageUrl(store, String(form.get('pageUrl') ?? '')); // from the preview; only the store's own https links
  // Barcode seen in the preview: fills the product's barcode if it had none (never overwrites).
  const gtin = normalizeGtin(String(form.get('gtin') ?? ''));
  try {
    await db.insert(listings).values({ productId, store, ref, pageUrl });
    if (gtin && !product.ean) {
      await db.update(products).set({ ean: gtin }).where(and(eq(products.id, productId), isNull(products.ean))).catch((e) => {
        if (!isUnique(e)) throw e; // another product already has it: leave this one without
      });
    }
  } catch (e) {
    if (isUnique(e)) throw new InputError(`Ese producto ya tiene ${STORES[store].name}, o ese artículo ya está en otro producto`);
    throw e;
  }
}

export async function setListingActive(db: Db, productId: number, listingId: number, active: boolean): Promise<void> {
  await db.update(listings).set({ active }).where(and(eq(listings.id, listingId), eq(listings.productId, productId)));
}

export async function deleteListing(db: Db, productId: number, listingId: number): Promise<void> {
  await db.delete(listings).where(and(eq(listings.id, listingId), eq(listings.productId, productId)));
}

// --- Preview (admin only: makes requests to the store from our server) ---

export type Preview =
  | { ok: true; ref: string; priceCents: number; currency: string; stock: string; name: string | null; url: string | null; gtin: string | null }
  | { ok: false; ref: string | null; message: string };

export async function previewListing(client: PoliteClient, store: StoreId, raw: string, productEan: string | null): Promise<Preview> {
  let ref: string;
  try {
    ref = parseRefInput(store, raw, productEan);
  } catch (e) {
    return { ok: false, ref: null, message: (e as Error).message };
  }
  const r: CheckResult = await checkListing(client, store, ref);
  if (!r.ok) {
    const message =
      r.error === 'blocked'
        ? `${STORES[store].name} no responde a este servidor. Podés agregarla igual: la revisión diaria la consulta desde otro lado.`
        : r.error === 'not_found'
          ? `${STORES[store].name} no tiene ese producto.`
          : `No se pudo leer: ${r.error}${r.detail ? ` (${r.detail.slice(0, 120)})` : ''}`;
    return { ok: false, ref, message };
  }
  return {
    ok: true,
    ref,
    priceCents: r.priceCents,
    currency: r.currency,
    stock: r.stock,
    name: r.name ?? null,
    url: safePageUrl(store, r.url) ?? (STORES[store].adapter === 'jsonld' ? `${STORES[store].origin}/product/${ref}` : null),
    gtin: r.gtin ?? null,
  };
}

const WooHit = z.object({
  id: z.number(),
  name: z.string(),
  permalink: z.string().optional(),
  is_in_stock: z.boolean().optional(),
  prices: z.object({ price: z.string(), currency_code: z.string().optional(), currency_minor_unit: z.number() }),
});

async function catalogHasRows(db: Db): Promise<boolean> {
  return (await db.select({ ref: catalog.ref }).from(catalog).limit(1)).length > 0;
}

export type SearchHit = {
  ref: string; // what "Usar" puts in the store field
  name: string;
  priceCents: number | null;
  currency: 'UYU' | 'USD';
  inStock: boolean | null;
  note?: string; // e.g. barcode, or which chains list it
};

/**
 * Name search in a store. Disco/Devoto/Geant: our copy of their sitemaps (no request to the
 * store). El Dorado: its public catalog search (returns barcodes). El Revoltijo: Store API.
 */
export async function searchStore(client: PoliteClient, db: Db, store: StoreId, term: string): Promise<SearchHit[]> {
  const s = STORES[store];
  const q = term.trim().slice(0, 60);
  if (q.length < 3) throw new InputError('Escribí al menos 3 letras');

  if (s.adapter === 'jsonld') {
    const hits = await searchCatalog(db, store as CatalogStore, q);
    if (!hits.length && !(await catalogHasRows(db))) throw new InputError('La lista de productos todavía no se cargó: pegá el link del producto');
    return hits.map((h) => ({
      ref: h.ref,
      name: h.name,
      priceCents: null,
      currency: 'UYU',
      inStock: null,
      note: h.stores.length > 1 ? `también en ${h.stores.filter((x) => x !== store).map((x) => STORES[x].name).join(' y ')}` : undefined,
    }));
  }

  if (s.adapter === 'woocommerce') {
    const hits = await storeSearch(client, s, wooSearchUrl(s.origin, q));
    // El Revoltijo's own search misses some multi-word queries ("pure puritas" finds nothing,
    // "puritas" finds "PURE DE PAPAS PURITAS"). Then: one more request with the longest word,
    // keeping only names that contain every word. Only when the first one came back empty.
    const words = queryWords(q).filter((w) => w.length >= 3);
    if (hits.length || words.length < 2) return hits;
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    const wide = await storeSearch(client, s, wooSearchUrl(s.origin, longest, 50));
    return wide.filter((h) => words.every((w) => queryWords(h.name).some((n) => n.startsWith(w) || n.includes(w)))).slice(0, 10);
  }
  return storeSearch(client, s, vtexTextSearchUrl(s.origin, q));
}

/** One search request to El Dorado (VTEX) or El Revoltijo (WooCommerce), parsed into hits. */
async function storeSearch(client: PoliteClient, s: (typeof STORES)[StoreId], url: string): Promise<SearchHit[]> {
  const res = await client.get(url, 'application/json');
  if (!res.ok) throw new InputError(res.error === 'blocked' ? `${s.name} no responde a este servidor: pegá el código o el número a mano` : `La búsqueda falló: ${res.error}`);
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new InputError('Respuesta inesperada de la tienda');
  }

  if (s.adapter === 'vtex') {
    try {
      return parseVtexHits(json).map((h) => ({ ref: h.ean, name: h.name, priceCents: h.priceCents, currency: 'UYU', inStock: h.inStock, note: `código ${h.ean}` }));
    } catch {
      throw new InputError('Respuesta inesperada de la tienda');
    }
  }
  if (!Array.isArray(json)) throw new InputError('Respuesta inesperada de la tienda');
  return json.flatMap((raw): SearchHit[] => {
    const p = WooHit.safeParse(raw);
    if (!p.success) return [];
    let priceCents: number | null = null;
    try {
      priceCents = minorUnitsToCents(p.data.prices.price, p.data.prices.currency_minor_unit);
    } catch {
      /* no usable price: still listed */
    }
    const currency = p.data.prices.currency_code === 'USD' ? 'USD' : 'UYU';
    return [{ ref: String(p.data.id), name: p.data.name.slice(0, 120), priceCents, currency, inStock: p.data.is_in_stock ?? null }];
  });
}

// --- "Check now" button: the daily run, from the server, right away ---

export const CHECK_NOW_LOCK_MS = 3 * 60_000;

/**
 * Same as the daily job (only listings without an ok price today, polite client) for one product
 * or all of them. Alerts are queued in the outbox; the next scheduled run sends them to Telegram.
 * Refuses while another run started in the last 3 minutes is still open (double clicks).
 */
export async function checkNow(
  db: Db,
  client: PoliteClient,
  productId: number | null,
  now = () => new Date(),
  batch: { maxPerStore?: number; attemptedSince?: string } = {},
): Promise<ScrapeSummary> {
  const since = new Date(now().getTime() - CHECK_NOW_LOCK_MS).toISOString();
  const [running] = await db
    .select({ id: scrapeRuns.id })
    .from(scrapeRuns)
    .where(and(isNull(scrapeRuns.finishedAt), gt(scrapeRuns.startedAt, since)))
    .limit(1);
  if (running) throw new InputError('Ya hay una revisión en curso: esperá un minuto.');
  const s = await runScrape({ db, client, now, trigger: 'admin', productIds: productId ? [productId] : undefined, ...batch });
  await queueAlerts(db, s.checkedOn, await computeAlerts(db, s.checkedOn));
  return s;
}

/** "?revisado=3-1-31" → message for the admin page (only numbers are read back). */
export function checkNowMessage(param: string | null): string | null {
  const m = /^(\d{1,4})-(\d{1,4})-(\d{1,4})$/.exec(param ?? '');
  if (!m) return null;
  const [ok, failed, skipped] = m.slice(1).map(Number);
  if (ok + failed === 0) return `Nada para revisar: ${skipped} ya tenían precio de hoy.`;
  return `Revisados: ${ok} con precio${failed ? `, ${failed} con error` : ''}${skipped ? ` (${skipped} ya tenían precio de hoy)` : ''}.`;
}

// --- One-step "new product": duplicates warning + product and stores saved together ---

export type Similar = { id: number; name: string; reason: 'barcode' | 'name' };

/** Products that look like this one (same barcode, or a very similar name of the same size). Warns, never blocks. */
export async function findSimilar(db: Db, name: string, ean: string | null): Promise<Similar[]> {
  const code = ean ? normalizeGtin(ean) : null;
  const all = await db.select({ id: products.id, name: products.name, ean: products.ean }).from(products);
  const size = parseSize(name);
  const out: Similar[] = [];
  for (const p of all) {
    if (code && p.ean === code) out.push({ id: p.id, name: p.name, reason: 'barcode' });
    else if (name.trim() && nameSimilarity(name, p.name) >= 0.6 && sameSize(size, parseSize(p.name)) !== false) {
      out.push({ id: p.id, name: p.name, reason: 'name' });
    }
  }
  return out.sort((a, b) => (a.reason === b.reason ? 0 : a.reason === 'barcode' ? -1 : 1)).slice(0, 5); // barcode first
}

const NewListings = z
  .array(z.object({ store: z.string(), ref: z.string().max(300), pageUrl: z.string().max(500).nullish(), gtin: z.string().max(20).nullish() }))
  .max(Object.keys(STORES).length);

/**
 * Creates the product and its stores as one unit: every store ref is validated first (same rules
 * as adding one by one); if inserting the stores fails, the product is removed again, so a failed
 * save never leaves a half product behind. Prices are NOT taken from the browser: the caller runs
 * checkNow() afterwards.
 */
export async function createProductWithListings(db: Db, form: FormData): Promise<number> {
  const data = parseProductForm(form);
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get('listings') ?? '[]'));
  } catch {
    throw new InputError('Datos de tiendas inválidos');
  }
  const parsed = NewListings.safeParse(raw);
  if (!parsed.success) throw new InputError('Datos de tiendas inválidos');
  const rows: { store: StoreId; ref: string; pageUrl: string | null }[] = [];
  let gtinFromStore: string | null = null;
  for (const l of parsed.data) {
    if (!isStoreId(l.store)) throw new InputError('Tienda desconocida');
    if (rows.some((r) => r.store === l.store)) throw new InputError(`${STORES[l.store].name} está dos veces`);
    rows.push({ store: l.store, ref: parseRefInput(l.store, l.ref, data.ean), pageUrl: safePageUrl(l.store, l.pageUrl) });
    gtinFromStore ??= normalizeGtin(l.gtin ?? '');
  }
  if (!rows.length) throw new InputError('Elegí al menos una tienda');

  let step: 'product' | 'listings' = 'product';
  try {
    // One transaction: a failure anywhere (or a dropped connection) leaves nothing behind.
    return await db.transaction(async (tx) => {
      const [{ id }] = await tx.insert(products).values({ ...data, ean: data.ean ?? gtinFromStore }).returning({ id: products.id });
      step = 'listings';
      await tx.insert(listings).values(rows.map((r) => ({ ...r, productId: id })));
      return id;
    });
  } catch (e) {
    if (!isUnique(e)) throw e;
    throw new InputError(step === 'product' ? 'Ya hay un producto con ese código de barras' : 'Alguna de esas tiendas ya está en otro producto con ese mismo artículo');
  }
}
