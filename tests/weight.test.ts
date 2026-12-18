import { describe, expect, test } from 'bun:test';
import { summarizeProduct, type CheckRow, type ListingRow, type ProductRow } from '../src/lib/dashboard';
import { applyItemOp, computeBasket } from '../src/lib/shopper';
import { formatWeight, lineCents, normalizeQty, weighedName, weighOf } from '../src/lib/weight';

describe('weight', () => {
  test('meat by 250 g from 1 kg; cold cuts and cheese by 100 g from 200 g; the rest by unit', () => {
    expect(weighOf({ name: 'Carne picada especial (por kg)', kind: 'Carne picada' })).toEqual({ step: 5, start: 20 });
    expect(weighOf({ name: 'Cuadril de ternera (por kg)' })).toEqual({ step: 5, start: 20 });
    expect(weighOf({ name: 'Jamón cocido Bordenave especial (por kg)' })).toEqual({ step: 2, start: 4 });
    expect(weighOf({ name: 'Queso sándwich Lover (por kg)' })).toEqual({ step: 2, start: 4 });
    expect(weighOf({ name: 'Queso Magretto Alpa 230 g' })).toBeNull();
  });
  test('text and price', () => {
    expect([4, 15, 20, 25, 30].map(formatWeight)).toEqual(['200 g', '750 g', '1 kg', '1,25 kg', '1,5 kg']);
    expect(lineCents(41900, 15, { step: 5, start: 20 })).toBe(31425); // 750 g at $ 419/kg
    expect(lineCents(5000, 3, null)).toBe(15000);
    expect(weighedName('Carne picada especial (por kg)')).toBe('Carne picada especial');
  });
  test('list ops move by the step and never below one step', () => {
    const meat = () => ({ step: 5, start: 20 });
    let s = applyItemOp({ list: new Map(), done: new Set() }, 'add:7', meat)!;
    expect(s.list.get(7)).toBe(20);
    s = applyItemOp(s, 'dec:7', meat)!;
    expect(s.list.get(7)).toBe(15);
    for (let i = 0; i < 5; i++) s = applyItemOp(s, 'dec:7', meat)!;
    expect(s.list.get(7)).toBe(5); // 250 g
    s = applyItemOp({ list: new Map([[7, 95]]), done: new Set() }, 'inc:7', meat)!;
    expect(s.list.get(7)).toBe(95); // 99 is the most: 4,75 kg is the last step
  });
  test('old or off-grid quantities snap to the grid', () => {
    const meat = { step: 5, start: 20 };
    expect(normalizeQty(1, meat)).toBe(20); // an old "1" (one kilo) → 1 kg
    expect(normalizeQty(7, meat)).toBe(5);
    expect(normalizeQty(8, meat)).toBe(10);
    expect(normalizeQty(3, null)).toBe(3);
    let s = applyItemOp({ list: new Map([[7, 1]]), done: new Set() }, 'dec:7', () => meat)!;
    expect(s.list.get(7)).toBe(15); // from 1 kg, never up
    s = applyItemOp({ list: new Map([[7, 1]]), done: new Set() }, 'inc:7', () => meat)!;
    expect(s.list.get(7)).toBe(25);
    expect(lineCents(36901, 1, meat)).toBe(36901); // charged as 1 kg, not 50 g
  });
  test('the basket charges the weight', () => {
    const p: ProductRow = { id: 1, name: 'Carne picada especial (por kg)', ean: null, myPriceCents: null, currency: 'UYU', kind: 'Carne picada' };
    const ls: ListingRow[] = [{ id: 1, productId: 1, store: 'eldorado', ref: 'x', pageUrl: null, active: true }];
    const cs: CheckRow[] = [{ listingId: 1, checkedOn: '2026-12-17', ok: true, priceCents: 36901, currency: 'UYU', stock: 'in', error: null }];
    const b = computeBasket([summarizeProduct(p, ls, cs, '2026-12-17')], new Map([[1, 15]]));
    expect(b.split.totalCents).toBe(27676); // 750 g × $ 369,01
    expect(b.split.byStore[0].items[0].cents).toBe(27676);
  });
});
