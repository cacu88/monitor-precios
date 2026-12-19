import { describe, expect, test } from 'bun:test';
import { summarizeProduct, type CheckRow, type ListingRow, type ProductRow } from '../src/lib/dashboard';
import { comparisonRows, csvResponse, historyRows, toCsv } from '../src/lib/export';

const today = '2026-12-19';
const product: ProductRow = { id: 1, name: 'Yerba Canarias 1 kg', ean: '7730241003654', myPriceCents: 22000, currency: 'UYU' };
const L = (id: number, store: string, active = true): ListingRow => ({ id, productId: 1, store, ref: 'x', pageUrl: null, active });
const ok = (listingId: number, checkedOn: string, priceCents: number): CheckRow => ({
  listingId, checkedOn, ok: true, priceCents, currency: 'UYU', stock: 'in', error: null,
});

describe('toCsv', () => {
  test('local: semicolon, decimal comma, BOM; intl: comma and dot', () => {
    expect(toCsv([['a', 1.5, null]], 'local')).toBe('\uFEFFa;1,5;\r\n');
    expect(toCsv([['a', 1.5, null]], 'intl')).toBe('\uFEFFa,1.5,\r\n');
  });

  test('quotes separators, quotes and newlines', () => {
    expect(toCsv([['a;b', 'say "x"', 'l1\nl2']], 'local')).toBe('\uFEFF"a;b";"say ""x""";"l1\nl2"\r\n');
  });

  test('text is never run as a formula; negative numbers stay numbers', () => {
    expect(toCsv([['=1+1', '+a', '-a', '@a', -5]], 'intl')).toBe("\uFEFF'=1+1,'+a,'-a,'@a,-5\r\n");
  });
});

test('barcodes stay text in Excel (leading zeros, no 7,7E+12); plain for scripts', () => {
  expect(toCsv([[{ code: '0012345678905' }]], 'local')).toBe('\uFEFF"=""0012345678905"""\r\n');
  expect(toCsv([[{ code: '0012345678905' }]], 'intl')).toBe('\uFEFF0012345678905\r\n');
  expect(toCsv([[{ code: '=1+1' }]], 'local')).toBe("\uFEFF'=1+1\r\n");
});

test('comparison: my price against the comparable prices', () => {
  const s = summarizeProduct(product, [L(1, 'disco'), L(2, 'eldorado'), L(3, 'geant')], [ok(1, today, 20000), ok(2, today, 21000), ok(3, '2026-12-01', 100)], today);
  const [header, row] = comparisonRows([s]);
  const get = (name: string) => row[header.indexOf(name)];
  expect(get('Mínimo')).toBe(200);
  expect(get('Tienda más barata')).toBe('Disco');
  expect(get('Promedio')).toBe(205);
  expect(get('Máximo')).toBe(210);
  expect(get('Diferencia vs. mínimo')).toBe(20);
  expect(get('Diferencia %')).toBe(10);
  expect(get('Tiendas comparadas')).toBe(2);
  expect(get('Geant')).toBeNull(); // old price: not comparable
});

test('comparison without prices leaves the figures empty', () => {
  const [header, row] = comparisonRows([summarizeProduct(product, [], [], today)]);
  for (const name of ['Mínimo', 'Promedio', 'Máximo', 'Diferencia %']) expect(row[header.indexOf(name)]).toBeNull();
});

test('history: newest first, failed checks without price, paused listings kept', () => {
  const failed: CheckRow = { listingId: 1, checkedOn: today, ok: false, priceCents: null, currency: null, stock: null, error: 'blocked' };
  const rows = historyRows([product], [L(1, 'disco'), L(2, 'geant', false)], [ok(1, '2026-12-18', 20000), failed, ok(2, '2026-12-17', 100)]);
  expect(rows).toHaveLength(4);
  expect(rows[3].slice(0, 5)).toEqual(['2026-12-17', product.name, { code: product.ean! }, 'Geant', 1]);
  expect(rows[1]).toEqual([today, product.name, { code: product.ean! }, 'Disco', null, null, null, null, 'la tienda bloqueó la consulta']);
  expect(rows[2]).toEqual(['2026-12-18', product.name, { code: product.ean! }, 'Disco', 200, 'UYU', null, 'en stock', null]);
});

test('response: download headers and format from the URL', async () => {
  const res = csvResponse([['a', 1.5]], new URL('http://x/?formato=intl'), 'f.csv');
  expect(res.headers.get('content-disposition')).toBe('attachment; filename="f.csv"');
  expect(await res.text()).toBe('\uFEFFa,1.5\r\n');
});
