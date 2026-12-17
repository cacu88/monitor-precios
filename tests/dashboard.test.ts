import { describe, expect, test } from 'bun:test';
import { buildLineChart, niceStep, sparkPath } from '../src/lib/chart';
import { dailyMin, formatPct, lastDays, summarizeProduct, verdictText, type CheckRow, type ListingRow, type ProductRow } from '../src/lib/dashboard';

const product: ProductRow = { id: 1, name: 'Yerba', ean: null, myPriceCents: 20000, currency: 'UYU' };
const L = (id: number, store: string, active = true): ListingRow => ({ id, productId: 1, store, ref: 'x', pageUrl: null, active });
const ok = (listingId: number, checkedOn: string, priceCents: number, currency: 'UYU' | 'USD' = 'UYU'): CheckRow => ({
  listingId, checkedOn, ok: true, priceCents, currency, stock: 'in', error: null,
});
const fail = (listingId: number, checkedOn: string): CheckRow => ({
  listingId, checkedOn, ok: false, priceCents: null, currency: null, stock: null, error: 'blocked',
});
const today = '2026-12-17';

describe('summarizeProduct', () => {
  test('cheapest among fresh same-currency prices, diff %, store order', () => {
    const s = summarizeProduct(product, [L(2, 'eldorado'), L(1, 'disco')], [ok(1, today, 19800), ok(2, today, 19500)], today);
    expect(s.listings.map((l) => l.listing.store)).toEqual(['disco', 'eldorado']);
    expect(s.cheapest?.listing.store).toBe('eldorado');
    expect(s.diffPct).toBeCloseTo(2.564, 2);
    expect(s.verdict).toBe('pricier');
    expect(s.tiedWithCheapest).toBe(0);
  });

  test('stale prices (> 3 days) and other currencies never count as cheapest', () => {
    const s = summarizeProduct(
      product,
      [L(1, 'disco'), L(2, 'devoto'), L(3, 'geant')],
      [ok(1, '2026-12-13', 100), ok(2, today, 5000, 'USD'), ok(3, '2026-12-14', 21000)],
      today,
    );
    expect(s.listings[0].fresh).toBe(false);
    expect(s.listings[1].comparable).toBe(false);
    expect(s.cheapest?.listing.store).toBe('geant'); // exactly 3 days old is still fresh
    expect(s.verdict).toBe('cheaper');
  });

  test('a failed check today keeps the last ok price, and counts as failing', () => {
    const s = summarizeProduct(product, [L(1, 'disco')], [ok(1, '2026-12-16', 19000), fail(1, today)], today);
    expect(s.listings[0].lastOk?.priceCents).toBe(19000);
    expect(s.listings[0].last?.ok).toBe(false);
    expect(s.failing).toBe(1);
    expect(s.cheapest?.lastOk?.priceCents).toBe(19000);
  });

  test('ties, paused listings, no own price, nothing comparable', () => {
    const tie = summarizeProduct(product, [L(1, 'disco'), L(2, 'devoto'), L(3, 'geant', false)], [ok(1, today, 19800), ok(2, today, 19800), ok(3, today, 100)], today);
    expect(tie.listings).toHaveLength(2); // paused listing ignored
    expect(tie.tiedWithCheapest).toBe(1);
    expect(summarizeProduct({ ...product, myPriceCents: null }, [L(1, 'disco')], [ok(1, today, 100)], today).verdict).toBe('no-own-price');
    expect(summarizeProduct(product, [L(1, 'disco')], [], today).verdict).toBe('no-comparable');
    expect(summarizeProduct(product, [L(1, 'disco')], [ok(1, today, 20000)], today).verdict).toBe('same');
  });

  test('spark: 30 days, cheapest per day, gaps stay null', () => {
    const s = summarizeProduct(product, [L(1, 'disco'), L(2, 'devoto')], [ok(1, '2026-12-16', 300), ok(2, '2026-12-16', 200), ok(1, today, 250)], today);
    expect(s.spark).toHaveLength(30);
    expect(s.spark.slice(-3)).toEqual([null, 200, 250]);
  });
});

describe('helpers', () => {
  test('lastDays crosses months, oldest first', () => {
    expect(lastDays('2026-03-01', 3)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });
  test('dailyMin ignores failed and other-currency rows', () => {
    expect(dailyMin([1], [ok(1, today, 500, 'USD'), fail(1, today)], 'UYU', [today])).toEqual([null]);
  });
  test('formatPct and verdict text', () => {
    expect(formatPct(12.54)).toBe('+12,5 %');
    expect(formatPct(-3)).toBe('−3 %');
    expect(formatPct(0)).toBe('0 %');
    expect(formatPct(0.04)).toBe('+<0,1 %'); // 1 cent over: never "▲ 0 %"
    expect(verdictText({ verdict: 'cheaper', diffPct: -2.2 }).text).toBe('−2,2 % · sos el más barato');
  });
});

describe('chart', () => {
  test('niceStep', () => {
    expect(niceStep(1200)).toBe(500);
    expect(niceStep(100)).toBe(25);
    expect(niceStep(0)).toBe(1);
  });
  test('null breaks the line; ticks cover data and my price', () => {
    const c = buildLineChart([{ id: 'a', label: 'A', values: [19800, null, 19500, 19600] }], 4, { refValue: 21000 });
    expect(c.lines[0].d.match(/M/g)).toHaveLength(2);
    expect(c.lines[0].points).toHaveLength(3);
    const vals = c.yTicks.map((t) => t.value);
    expect(Math.min(...vals)).toBeLessThanOrEqual(19500);
    expect(Math.max(...vals)).toBeGreaterThanOrEqual(21000);
    expect(c.ref!.y).toBeGreaterThanOrEqual(c.plot.top);
    expect(c.xTicks.at(-1)!.i).toBe(3); // last day always labeled
  });
  test('flat data and a single point do not divide by zero', () => {
    const c = buildLineChart([{ id: 'a', label: 'A', values: [100, 100] }], 2);
    expect(c.lines[0].points.every((p) => Number.isFinite(p.y))).toBe(true);
    const one = buildLineChart([{ id: 'a', label: 'A', values: [100] }], 1);
    expect(Number.isFinite(one.lines[0].points[0].x)).toBe(true);
    expect(buildLineChart([], 5).lines).toEqual([]);
    const flat = buildLineChart([{ id: 'a', label: 'A', values: [20000, 20000] }], 2);
    expect(flat.lines[0].points[0].y).toBeLessThan(flat.plot.bottom); // flat data not glued to the axis
  });
  test('sparkPath', () => {
    expect(sparkPath([null, null])).toBe('');
    expect(sparkPath([1, null, 3]).match(/M/g)).toHaveLength(2);
    expect(sparkPath([5, 5])).not.toContain('NaN');
    expect(sparkPath([null, null, 19500])).toContain('h0'); // a lone point is still drawn
  });
});
