import { readFileSync } from 'node:fs';
import type { ClientOptions, FetchLike } from './polite-client';

// End-to-end tests only (E2E_FAKE_STORES=1, never on Vercel): the admin preview talks to a fake
// El Revoltijo and Disco built from fixtures/, so screen tests never touch a real store.
export function fakeStoresEnabled(): boolean {
  return process.env.E2E_FAKE_STORES === '1' && !process.env.VERCEL;
}

export function fakeStoreOptions(): ClientOptions {
  const fetch: FetchLike = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/robots.txt') return new Response('', { status: 404 });
    const products = JSON.parse(readFileSync(new URL('../../fixtures/revoltijo-search.json', import.meta.url), 'utf8')) as { id: number }[];
    if (u.host === 'www.disco.com.uy' && u.pathname.startsWith('/product/')) {
      return new Response(readFileSync(new URL('../../fixtures/disco-product.html', import.meta.url), 'utf8'), { headers: { 'content-type': 'text/html' } });
    }
    if (u.host !== 'www.elrevoltijo.com.uy') return new Response('not found', { status: 404 });
    if (u.pathname === '/wp-json/wc/store/v1/products') return Response.json(products);
    const one = products.find((p) => u.pathname === `/wp-json/wc/store/v1/products/${p.id}`);
    return one ? Response.json(one) : new Response('{}', { status: 404 });
  };
  return { fetch, guard: { resolve: async () => ['93.184.216.34'] }, minDelayMs: 0 };
}

/** Client for store requests made by the web server (admin "check now"): fake stores in e2e. */
export function serverStoreOptions(): ClientOptions {
  return fakeStoresEnabled() ? fakeStoreOptions() : {};
}
