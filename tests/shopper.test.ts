import { describe, expect, test } from 'bun:test';
import { summarizeProduct, type CheckRow, type ListingRow, type ProductRow } from '../src/lib/dashboard';
import { applyItemOp, computeBasket, MAX_QTY, parseDone, parseList, parseMyStores, serializeList, serializeMyStores } from '../src/lib/shopper';

const today = '2026-12-17';
const P = (id: number, name: string, currency: 'UYU' | 'USD' = 'UYU'): ProductRow => ({ id, name, ean: null, myPriceCents: null, currency });
let nextId = 1;
const listings: ListingRow[] = [];
const checks: CheckRow[] = [];
function price(productId: number, store: string, cents: number, day = today) {
  const id = nextId++;
  listings.push({ id, productId, store, ref: `r${id}`, pageUrl: null, active: true });
  checks.push({ listingId: id, checkedOn: day, ok: true, priceCents: cents, currency: 'UYU', stock: 'in', error: null });
}
const arroz = P(1, 'Arroz');
const yerba = P(2, 'Yerba');
const cafe = P(3, 'Café');
price(1, 'revoltijo', 5400);
price(1, 'eldorado', 6700);
price(1, 'disco', 5000);
price(2, 'revoltijo', 21000);
price(2, 'eldorado', 19500);
price(3, 'eldorado', 40000);
const summaries = (mine: Set<string> | null) => [arroz, yerba, cafe].map((p) => summarizeProduct(p, listings, checks, today, mine));

describe('list actions', () => {
  const run = (...ops: string[]) => {
    let s = { list: new Map([[1, 2]]), done: new Set<number>() };
    for (const op of ops) s = applyItemOp(s, op)!;
    return { list: serializeList(s.list), done: [...s.done] };
  };
  test('add, quantities within limits, remove', () => {
    expect(run('add:5', 'add:5', 'inc:1').list).toBe('1:3,5:1'); // adding twice (double tap) keeps 1
    expect(run('dec:1', 'dec:1', 'dec:1').list).toBe('1:1'); // never disappears by subtracting
    expect(run(...Array(120).fill('inc:1')).list).toBe(`1:${MAX_QTY}`);
    expect(run('remove:1').list).toBe('');
    expect(run('inc:9', 'tick:9', 'add:0')).toEqual({ list: '1:2', done: [] }); // not in the list
  });
  test('cross out is repeatable; removing, sweeping and clearing forget it', () => {
    expect(run('tick:1', 'tick:1').done).toEqual([1]);
    expect(run('tick:1', 'untick:1').done).toEqual([]);
    expect(run('tick:1', 'remove:1', 'add:1')).toEqual({ list: '1:1', done: [] });
    expect(run('add:5', 'tick:1', 'sweep:0')).toEqual({ list: '5:1', done: [] });
    expect(run('add:5', 'tick:1', 'clear:0')).toEqual({ list: '', done: [] });
  });
  test('unknown actions are refused; malformed crossed-out ids dropped', () => {
    for (const op of ['', 'null', 'tick', 'tick:x', 'drop:1', 'tick:1 ', 'tick:-1']) expect(applyItemOp({ list: new Map(), done: new Set() }, op)).toBeNull();
    expect([...parseDone('1,x,02,0,7,7')]).toEqual([1, 7]);
  });
});

describe('cookies', () => {
  test('my stores: unknown dropped, all or none = no filter', () => {
    expect([...parseMyStores('revoltijo,nope,eldorado')!]).toEqual(['revoltijo', 'eldorado']);
    expect(parseMyStores('')).toBeNull();
    expect(parseMyStores(undefined)).toBeNull();
    expect(serializeMyStores(['eldorado', 'revoltijo', 'x'])).toBe('eldorado,revoltijo');
    expect(serializeMyStores(['disco', 'devoto', 'geant', 'eldorado', 'revoltijo'])).toBe('');
  });
  test('list: strict, 1..99, round trip', () => {
    expect([...parseList('1:2,2:0,3:100,x:1,4:1:1,5:99,0:3')]).toEqual([[1, 2], [5, 99]]);
    expect(parseList('1:1,'.repeat(100_000)).size).toBe(1); // huge cookie: bounded work
    expect(serializeList(new Map([[1, 2], [5, 99], [6, 0]]))).toBe('1:2,5:99');
  });
});

describe('computeBasket', () => {
  test('per store totals, cheapest split and savings, in my stores only', () => {
    const b = computeBasket(summaries(new Set(['revoltijo', 'eldorado'])), new Map([[1, 2], [2, 1]]));
    // Revoltijo: 2×54 + 210 = 318; El Dorado: 2×67 + 195 = 329. Disco's cheaper rice is not mine.
    expect(b.stores.map((s) => [s.store, s.totalCents, s.missing.length])).toEqual([['revoltijo', 31800, 0], ['eldorado', 32900, 0]]);
    expect(b.bestSingle?.store).toBe('revoltijo');
    expect(b.split.totalCents).toBe(2 * 5400 + 19500);
    expect(b.split.byStore.map((g) => g.store).sort()).toEqual(['eldorado', 'revoltijo']);
    expect(b.savingsCents).toBe(31800 - 30300);
  });
  test('a store missing something is never "everything here"', () => {
    const b = computeBasket(summaries(new Set(['revoltijo', 'eldorado'])), new Map([[1, 1], [3, 1]]));
    expect(b.stores[0]).toMatchObject({ store: 'eldorado', missing: [] });
    expect(b.stores[1]).toMatchObject({ store: 'revoltijo', missing: ['Café'] });
    expect(b.bestSingle?.store).toBe('eldorado');
  });
  test('nothing in my stores, other currency, empty list', () => {
    const b = computeBasket(summaries(new Set(['geant'])), new Map([[1, 1]]));
    expect(b.split.missing).toEqual(['Arroz']);
    expect(b.bestSingle).toBeNull();
    expect(b.savingsCents).toBeNull();
    const usd = computeBasket([summarizeProduct(P(9, 'Vino', 'USD'), [], [], today)], new Map([[9, 1]]));
    expect(usd.otherCurrency).toEqual(['Vino']);
    expect(computeBasket(summaries(null), new Map()).items).toEqual([]);
  });
  test('a tie goes to the store that has everything (no second trip for the same money)', () => {
    const ls: ListingRow[] = [];
    const cs: CheckRow[] = [];
    let id = 100;
    const add = (pid: number, store: string, cents: number) => {
      ls.push({ id, productId: pid, store, ref: `t${id}`, pageUrl: null, active: true });
      cs.push({ listingId: id++, checkedOn: today, ok: true, priceCents: cents, currency: 'UYU', stock: 'in', error: null });
    };
    add(1, 'disco', 5000);
    add(1, 'eldorado', 5000);
    add(3, 'eldorado', 40000);
    const b = computeBasket([arroz, cafe].map((p) => summarizeProduct(p, ls, cs, today)), new Map([[1, 1], [3, 1]]));
    expect(b.bestSingle?.store).toBe('eldorado');
    expect(b.split.byStore.map((g) => g.store)).toEqual(['eldorado']);
    expect(b.savingsCents).toBe(0);
  });
});
