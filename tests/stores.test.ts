import { describe, expect, test } from 'bun:test';
import { checkListing, listingUrl } from '../src/lib/stores';
import { PoliteClient } from '../src/lib/polite-client';

const fixture = (name: string) => Bun.file(new URL(`../fixtures/${name}`, import.meta.url)).text();

describe('stores', () => {
  test('listing URLs per platform, refs validated', () => {
    expect(listingUrl('devoto', 'arroz-patna-blue-patna-1-kg/521100')).toBe('https://www.devoto.com.uy/product/arroz-patna-blue-patna-1-kg/521100');
    expect(listingUrl('revoltijo', '23405')).toBe('https://www.elrevoltijo.com.uy/wp-json/wc/store/v1/products/23405');
    expect(() => listingUrl('disco', '../../admin')).toThrow();
    expect(() => listingUrl('disco', '../123')).toThrow();
    expect(() => listingUrl('disco', 'x/../123')).toThrow();
    expect(() => listingUrl('eldorado', 'abc')).toThrow();
  });
  test('checkListing end to end with fake network', async () => {
    const disco = await fixture('disco-product.html');
    const client = new PoliteClient({
      minDelayMs: 0,
      fetch: async (url) =>
        url.endsWith('/robots.txt') ? new Response('', { status: 404 })
        : url.includes('/product/') ? new Response(disco, { status: 200 })
        : new Response('[]', { status: 206 }),
    });
    expect(await checkListing(client, 'disco', 'arroz-parboiled-blue-patna-5-kg/379159')).toMatchObject({ ok: true, adapter: 'jsonld', priceCents: 30900, stock: 'unknown' });
    expect(await checkListing(client, 'eldorado', '7730114000117')).toMatchObject({ ok: false, error: 'not_found' });
    expect(await checkListing(client, 'disco', 'bad ref')).toMatchObject({ ok: false, error: 'parse' });
  });
});
