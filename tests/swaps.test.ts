import { describe, expect, test } from 'bun:test';
import { summarizeProduct, type CheckRow, type ListingRow, type ProductRow } from '../src/lib/dashboard';
import { parseSwapOp, suggestSwaps } from '../src/lib/swaps';

const today = '2026-12-17';
const listings: ListingRow[] = [];
const checks: CheckRow[] = [];
let nextId = 1;
const P = (id: number, name: string, kind: string | null = null): ProductRow => ({ id, name, ean: null, myPriceCents: null, currency: 'UYU', kind });
function price(productId: number, store: string, cents: number) {
  const id = nextId++;
  listings.push({ id, productId, store, ref: `r${id}`, pageUrl: null, active: true });
  checks.push({ listingId: id, checkedOn: today, ok: true, priceCents: cents, currency: 'UYU', stock: 'in', error: null });
}
const products = [
  P(1, 'Papel higiénico Higienol texturado 4 un.'),
  P(2, 'Papel higiénico Noble 16 un.'),
  P(3, 'Papel higiénico Elite doble hoja 4 un.'),
  P(4, 'Avena La Abundancia 400 g', 'Avena'),
  P(5, 'Avena La Abundancia 1 kg', 'Avena'),
  P(6, 'Avena Quaker 500 g', 'Avena'),
];
price(1, 'revoltijo', 5900); // 14,75 a roll
price(2, 'revoltijo', 15900); // 9,94 a roll
price(3, 'revoltijo', 18100);
price(4, 'disco', 7200); // 180 a kilo
price(5, 'revoltijo', 10800); // 108 a kilo
price(6, 'disco', 7100); // 142 a kilo
const rows = (mine: Set<string> | null = null) => products.map((p) => summarizeProduct(p, listings, checks, today, mine));
const none = () => 0;
const empty = new Set<number>();

describe('suggestSwaps', () => {
  test('the cheapest of the same type per unit, for the same amount', () => {
    const [s] = suggestSwaps(rows(), new Map([[1, 1]]), none, empty, empty);
    expect(s).toMatchObject({ from: { id: 1, qty: 1 }, to: { id: 2, qty: 1, store: 'revoltijo' }, per: 'u', savingCents: (1475 - 994) * 4, percent: 33, more: true });
  });
  test('quantity buys about the same amount; ordered by saving', () => {
    const swaps = suggestSwaps(rows(), new Map([[1, 1], [4, 5]]), none, empty, empty);
    expect(swaps.map((s) => [s.from.id, s.to.id, s.to.qty])).toEqual([[4, 5, 2], [1, 2, 1]]); // 5 × 400 g = 2 kg
    expect(swaps[0].savingCents).toBe((18000 - 10800) * 2);
    expect(swaps[0].more).toBe(false);
  });
  test('"no me lo propongas" goes to the next one; "dejar el mío" stops it; nothing worse is proposed', () => {
    const [s] = suggestSwaps(rows(), new Map([[4, 1]]), none, empty, new Set([5]));
    expect(s.to.id).toBe(6); // Quaker 142 < 180
    expect(suggestSwaps(rows(), new Map([[4, 1]]), none, new Set([4]), empty)).toEqual([]);
    expect(suggestSwaps(rows(), new Map([[2, 1]]), none, empty, empty)).toEqual([]); // already the cheapest
    expect(suggestSwaps(rows(), new Map([[1, 1], [2, 1]]), none, empty, empty)).toEqual([]); // Noble is already in the list
  });
  test('only my stores, and the day promo counts', () => {
    expect(suggestSwaps(rows(new Set(['disco'])), new Map([[4, 1]]), none, empty, empty).map((s) => s.to.id)).toEqual([6]);
    // 10 % at disco: the 400 g bag is 162/kg, Quaker 127,80/kg → still a swap, smaller saving.
    const [s] = suggestSwaps(rows(new Set(['disco'])), new Map([[4, 1]]), (st) => (st === 'disco' ? 10 : 0), empty, empty);
    expect(s.from.unitCents).toBe(16200);
  });
  test('tiny savings are not worth a change', () => {
    const near = [P(7, 'Arroz Saman 1 kg', 'Arroz'), P(8, 'Arroz Blue Patna 1 kg', 'Arroz')];
    price(7, 'disco', 6000);
    price(8, 'disco', 5800); // $ 2 less
    const rs = near.map((p) => summarizeProduct(p, listings, checks, today));
    expect(suggestSwaps(rs, new Map([[7, 1]]), none, empty, empty)).toEqual([]);
  });
});

test('parseSwapOp', () => {
  expect(parseSwapOp('swap:1:2:3')).toEqual({ from: 1, to: 2, qty: 3 });
  for (const bad of ['swap:1:1:1', 'swap:1:2:0', 'swap:0:2:1', 'swap:1:2:1000', 'swap:1:2', 'add:1']) expect(parseSwapOp(bad)).toBeNull();
});
