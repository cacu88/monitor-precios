import { parseJsonLdProduct } from './adapters/jsonld';
import { parseVtexSearch, vtexEanUrl } from './adapters/vtex';
import { parseWooProduct, wooProductUrl } from './adapters/woocommerce';
import type { PoliteClient } from './polite-client';
import { ParseError, type AdapterId, type CheckResult, type Extracted } from './types';

export type StoreId = 'disco' | 'devoto' | 'geant' | 'eldorado' | 'revoltijo';

type Store = { id: StoreId; name: string; origin: string; adapter: AdapterId; city?: string };

export const STORES: Record<StoreId, Store> = {
  disco: { id: 'disco', name: 'Disco', origin: 'https://www.disco.com.uy', adapter: 'jsonld' },
  devoto: { id: 'devoto', name: 'Devoto', origin: 'https://www.devoto.com.uy', adapter: 'jsonld' },
  geant: { id: 'geant', name: 'Geant', origin: 'https://www.geant.com.uy', adapter: 'jsonld' },
  eldorado: { id: 'eldorado', name: 'El Dorado', origin: 'https://www.eldorado.com.uy', adapter: 'vtex' },
  revoltijo: { id: 'revoltijo', name: 'El Revoltijo', origin: 'https://www.elrevoltijo.com.uy', adapter: 'woocommerce', city: 'Salto' },
};

export function isStoreId(v: string): v is StoreId {
  return Object.hasOwn(STORES, v);
}

/**
 * How each store identifies a product (listing.ref):
 * - jsonld (Disco group): "<slug>/<id>" from /product/<slug>/<id>
 * - vtex (El Dorado): the EAN-13
 * - woocommerce (El Revoltijo): the numeric product id
 */
export function listingUrl(store: StoreId, ref: string): string {
  const s = STORES[store];
  switch (s.adapter) {
    case 'jsonld':
      // slug/id; the slug can't start with a dot nor contain "..": no path traversal out of /product/
      if (!/^[a-z0-9][a-z0-9.'-]*\/\d+$/i.test(ref) || ref.includes('..')) throw new Error(`bad ${store} ref: ${ref}`);
      return `${s.origin}/product/${ref}`;
    case 'vtex':
      if (!/^\d{8,14}$/.test(ref)) throw new Error(`bad ${store} ref: ${ref}`);
      return vtexEanUrl(s.origin, ref);
    case 'woocommerce':
      if (!/^\d+$/.test(ref)) throw new Error(`bad ${store} ref: ${ref}`);
      return wooProductUrl(s.origin, Number(ref));
  }
}

/** A page URL from a store response, kept only if it is https on that store's own origin (it ends up in an href). */
export function safePageUrl(store: StoreId, raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.origin === STORES[store].origin && u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Public product page for people (the dashboard links here). */
export function listingPageUrl(store: StoreId, ref: string, permalink?: string | null): string {
  const s = STORES[store];
  if (s.adapter === 'jsonld') return `${s.origin}/product/${ref}`;
  return safePageUrl(store, permalink) ?? s.origin;
}

export function parseFor(store: StoreId, ref: string, body: string): Extracted {
  const adapter = STORES[store].adapter;
  if (adapter === 'jsonld') return parseJsonLdProduct(body, { trustAvailability: false });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ParseError('response is not JSON');
  }
  return adapter === 'vtex' ? parseVtexSearch(json, ref) : parseWooProduct(json, Number(ref));
}

export async function checkListing(client: PoliteClient, store: StoreId, ref: string): Promise<CheckResult> {
  const adapter = STORES[store].adapter;
  let url: string;
  try {
    url = listingUrl(store, ref);
  } catch (e) {
    return { ok: false, adapter, error: 'parse', detail: (e as Error).message };
  }
  const res = await client.get(url, adapter === 'jsonld' ? 'text/html' : 'application/json');
  if (!res.ok) return { ok: false, adapter, error: res.error, detail: res.detail };
  try {
    return { ok: true, adapter, ...parseFor(store, ref, res.body) };
  } catch (e) {
    if (e instanceof ParseError) {
      // VTEX/Woo: product missing from the response is a not_found, not a parser bug.
      const missing = /not in response/.test(e.message);
      return { ok: false, adapter, error: missing ? 'not_found' : 'parse', detail: e.message };
    }
    throw e;
  }
}
