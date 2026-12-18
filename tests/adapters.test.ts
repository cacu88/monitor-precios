import { describe, expect, test } from 'bun:test';
import { availabilityToStock, parseJsonLdProduct } from '../src/lib/adapters/jsonld';
import { parseVtexSearch, vtexEanUrl } from '../src/lib/adapters/vtex';
import { parseWooProduct } from '../src/lib/adapters/woocommerce';
import { ParseError } from '../src/lib/types';

const fixture = (name: string) => Bun.file(new URL(`../fixtures/${name}`, import.meta.url)).text();
const page = (...blocks: string[]) =>
  `<html><head>${blocks.map((b) => `<script type="application/ld+json">${b}</script>`).join('')}</head></html>`;

describe('jsonld (Disco group)', () => {
  test('real Disco page: entity-encoded type attribute, 14-digit gtin, stock ignored', async () => {
    const html = await fixture('disco-product.html');
    expect(html).toContain('application/ld&#x2B;json');
    expect(parseJsonLdProduct(html, { trustAvailability: false })).toEqual({
      priceCents: 30900,
      currency: 'UYU',
      stock: 'unknown',
      name: 'Arroz parboiled BLUE PATNA 5 kg',
      gtin: '7730114000575',
    });
  });
  test('real Geant page with decimals; availability when trusted', async () => {
    const r = parseJsonLdProduct(await fixture('geant-product.html'), { trustAvailability: true });
    expect(r.priceCents).toBe(444255);
    expect(r.stock).toBe('out');
  });
  test('offers as array, AggregateOffer, @graph, broken block before the good one', () => {
    const opts = { trustAvailability: true };
    const arr = page(JSON.stringify({ '@type': 'Product', offers: [{ '@type': 'Offer', price: '120.50', priceCurrency: 'USD', availability: 'https://schema.org/InStock' }] }));
    expect(parseJsonLdProduct(arr, opts)).toMatchObject({ priceCents: 12050, currency: 'USD', stock: 'in' });
    const agg = page(JSON.stringify({ '@type': 'Product', offers: { '@type': 'AggregateOffer', lowPrice: 99, highPrice: 150, priceCurrency: 'UYU' } }));
    expect(parseJsonLdProduct(agg, opts).priceCents).toBe(9900);
    const graph = page('{ not json', JSON.stringify({ '@graph': [{ '@type': 'WebSite' }, { '@type': ['Product'], offers: { price: 48, priceCurrency: 'UYU' } }] }));
    expect(parseJsonLdProduct(graph, opts).priceCents).toBe(4800);
  });
  test('ambiguous price string "12.990" is a parse error, never $12,99', () => {
    const html = page(JSON.stringify({ '@type': 'Product', offers: { price: '12.990', priceCurrency: 'UYU' } }));
    expect(() => parseJsonLdProduct(html, { trustAvailability: false })).toThrow(/ambiguous/);
  });
  test('AggregateOffer with lowPrice 0 falls back to its offers; a bad block does not hide a good one', () => {
    const opts = { trustAvailability: false };
    const agg = page(JSON.stringify({ '@type': 'Product', offers: { '@type': 'AggregateOffer', lowPrice: 0, priceCurrency: 'UYU',
      offers: [{ '@type': 'Offer', price: 0 }, { '@type': 'Offer', price: '59.00', priceCurrency: 'UYU' }] } }));
    expect(parseJsonLdProduct(agg, opts).priceCents).toBe(5900);
    const twoBlocks = page(JSON.stringify({ '@type': 'Product', offers: { price: 48 } }), JSON.stringify({ '@type': 'Product', offers: { price: 48, priceCurrency: 'UYU' } }));
    expect(parseJsonLdProduct(twoBlocks, opts).priceCents).toBe(4800);
  });
  test('ignores shipping MonetaryAmount and other types; missing currency fails', () => {
    const noProduct = page(JSON.stringify({ '@type': 'Organization', name: 'Disco' }));
    expect(() => parseJsonLdProduct(noProduct, { trustAvailability: false })).toThrow(ParseError);
    const noCurrency = page(JSON.stringify({ '@type': 'Product', offers: { price: 48 } }));
    expect(() => parseJsonLdProduct(noCurrency, { trustAvailability: false })).toThrow(ParseError);
  });
  test('availability mapping', () => {
    expect(availabilityToStock('http://schema.org/InStock')).toBe('in');
    expect(availabilityToStock('https://schema.org/OutOfStock')).toBe('out');
    expect(availabilityToStock(undefined)).toBe('unknown');
    expect(availabilityToStock('PreOrder')).toBe('unknown');
  });
});

describe('vtex (El Dorado)', () => {
  test('real response', async () => {
    const json = JSON.parse(await fixture('eldorado-search.json'));
    expect(parseVtexSearch(json, '7730114000148')).toEqual({
      priceCents: 29300, currency: 'UYU', stock: 'in', name: 'Arroz Blue Patna 5Kg', gtin: '7730114000148',
      url: 'https://www.eldorado.com.uy/arroz-blue-patna-5kg/p', regularCents: null,
    });
  });
  test('a null product link does not break parsing', async () => {
    const json = JSON.parse(await fixture('eldorado-search.json'));
    json[0].link = null;
    expect(parseVtexSearch(json, '7730114000148')).toMatchObject({ priceCents: 29300, url: undefined });
  });
  const offer = (Price: number, AvailableQuantity: number) => ({ Price, ListPrice: Price, AvailableQuantity });
  const multi = [{
    productName: 'Yerba X',
    items: [
      { itemId: '201', ean: '7730241003708', sellers: [{ sellerId: '1', sellerDefault: true, commertialOffer: offer(0, 0) }] },
      { itemId: '204', ean: '7730241003654', sellers: [
        { sellerId: '1', sellerDefault: true, commertialOffer: offer(0, 0) },
        { sellerId: 'mkt', commertialOffer: offer(499, 3) },
      ] },
    ],
  }];
  test('ListPrice above Price is the usual price (an offer); equal or lower is not', () => {
    const one = (o: object) => [{ productName: 'Carne', items: [{ itemId: '1', ean: '2251300000001', sellers: [{ sellerId: '1', sellerDefault: true, commertialOffer: o }] }] }];
    expect(parseVtexSearch(one({ Price: 369.01, ListPrice: 419, AvailableQuantity: 5 }), '2251300000001')).toMatchObject({ priceCents: 36901, regularCents: 41900 });
    expect(parseVtexSearch(one({ Price: 419, ListPrice: 419, AvailableQuantity: 5 }), '2251300000001')).toMatchObject({ regularCents: null });
    expect(parseVtexSearch(one({ Price: 419, AvailableQuantity: 5 }), '2251300000001')).toMatchObject({ regularCents: null });
    expect(parseVtexSearch(one({ Price: 293, ListPrice: 200000000, AvailableQuantity: 1 }), '2251300000001')).toMatchObject({ priceCents: 29300, regularCents: null });
    expect(parseVtexSearch(one({ Price: 293, ListPrice: '419', AvailableQuantity: 1 }), '2251300000001')).toMatchObject({ priceCents: 29300, regularCents: null });
  });
  test('multi-SKU: picks the SKU by EAN and the seller with stock, never $0', () => {
    expect(parseVtexSearch(multi, '7730241003654')).toMatchObject({ priceCents: 49900, stock: 'in' });
  });
  test('SKU without stock and Price 0 → parse error; with price → out', () => {
    expect(() => parseVtexSearch(multi, '7730241003708')).toThrow(ParseError);
    const out = [{ productName: 'Y', items: [{ itemId: '1', ean: '7730241003654', sellers: [{ sellerId: '1', sellerDefault: true, commertialOffer: offer(198, 0) }] }] }];
    expect(parseVtexSearch(out, '7730241003654')).toMatchObject({ priceCents: 19800, stock: 'out' });
  });
  test('invalid target EAN never matches SKUs without EAN (null === null)', () => {
    const other = [{ productName: 'Otro', items: [{ itemId: '1', ean: null, sellers: [{ sellerId: '1', commertialOffer: offer(100, 5) }] }] }];
    expect(() => parseVtexSearch(other, '1234567890123')).toThrow(/invalid EAN/);
    expect(() => parseVtexSearch(other, '7730241003654')).toThrow(/not in response/);
  });
  test('keeps looking after an unpriced match; prefers the default seller', () => {
    const json = [
      { productName: 'A', items: [{ itemId: '1', ean: '7730241003654', sellers: [{ sellerId: '1', commertialOffer: offer(0, 0) }] }] },
      { productName: 'B', items: [{ itemId: '2', ean: '7730241003654', sellers: [
        { sellerId: 'mkt', commertialOffer: offer(150, 9) },
        { sellerId: '1', sellerDefault: true, commertialOffer: offer(198, 4) },
      ] }] },
    ];
    expect(parseVtexSearch(json, '7730241003654')).toMatchObject({ name: 'B', priceCents: 19800, stock: 'in' });
  });
  test('EAN missing / bad shape', () => {
    expect(() => parseVtexSearch([], '7730241003654')).toThrow(/not in response/);
    expect(() => parseVtexSearch({ error: 'x' }, '7730241003654')).toThrow(ParseError);
  });
  test('URL encodes the filter (no "+")', () => {
    expect(vtexEanUrl('https://www.eldorado.com.uy', '7730114000117')).toBe(
      'https://www.eldorado.com.uy/api/catalog_system/pub/products/search?fq=alternateIds_Ean%3A7730114000117',
    );
  });
});

describe('woocommerce (El Revoltijo)', () => {
  test('real response, picked by id', async () => {
    const json = JSON.parse(await fixture('revoltijo-search.json'));
    expect(parseWooProduct(json, 23407)).toEqual({
      priceCents: 2800, currency: 'UYU', stock: 'in', name: 'ARROZ COOPAR BLUE PATNA 1/2 KG.', gtin: null,
      url: 'https://www.elrevoltijo.com.uy/producto/arroz-coopar-blue-patna-1-2-kg/', regularCents: null,
    });
    expect(parseWooProduct(json[0], 23407).priceCents).toBe(2800);
    expect(() => parseWooProduct(json, 1)).toThrow(/not in response/);
  });
  test('on sale: regular_price above price; a bad regular price is ignored', () => {
    const p = (prices: object) => ({ id: 5, name: 'X', is_in_stock: true, prices: { currency_code: 'UYU', currency_minor_unit: 2, ...prices } });
    expect(parseWooProduct(p({ price: '4200', regular_price: '4700' }), 5)).toMatchObject({ priceCents: 4200, regularCents: 4700 });
    expect(parseWooProduct(p({ price: '4700', regular_price: '4700' }), 5)).toMatchObject({ regularCents: null });
    expect(parseWooProduct(p({ price: '4700', regular_price: 'x' }), 5)).toMatchObject({ priceCents: 4700, regularCents: null });
    expect(parseWooProduct(p({ price: '4700', regular_price: 4700 }), 5)).toMatchObject({ priceCents: 4700, regularCents: null });
    expect(parseWooProduct(p({ price: '4700', regular_price: { a: 1 } }), 5)).toMatchObject({ priceCents: 4700, regularCents: null });
  });
  test('a null permalink does not break parsing', () => {
    const p = { id: 5, name: 'X', is_in_stock: true, permalink: null, prices: { price: '4700', currency_code: 'UYU', currency_minor_unit: 2 } };
    expect(parseWooProduct(p, 5)).toMatchObject({ priceCents: 4700, url: undefined });
  });
  test('out of stock and bad shapes', () => {
    const p = { id: 5, name: 'X', is_in_stock: false, prices: { price: '4700', currency_code: 'UYU', currency_minor_unit: 2 } };
    expect(parseWooProduct(p, 5).stock).toBe('out');
    expect(() => parseWooProduct({ ...p, prices: { ...p.prices, price: '' } }, 5)).toThrow(ParseError);
    expect(() => parseWooProduct({ ...p, prices: { ...p.prices, price: '0' } }, 5)).toThrow(ParseError);
  });
});
