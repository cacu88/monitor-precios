import { describe, expect, test } from 'bun:test';
import { evaluateAlerts, type CheckRow } from '../src/lib/alerts';

const cfg = { myPriceCents: 5000, myCurrency: 'UYU' as const, dropPct: 10, failingDays: 3 };
let day = 0;
const ok = (price: number, stock: CheckRow['stock'] = 'unknown', currency: CheckRow['currency'] = 'UYU'): CheckRow =>
  ({ checkedOn: `2026-12-${String(++day).padStart(2, '0')}`, ok: true, priceCents: price, currency, stock });
const fail = (): CheckRow => ({ checkedOn: `2026-12-${String(++day).padStart(2, '0')}`, ok: false, priceCents: null, currency: null, stock: null });

describe('evaluateAlerts', () => {
  test('first check ever (even below my price) → nothing', () => {
    expect(evaluateAlerts([ok(4000)], cfg)).toEqual([]);
  });
  test('first ok check after failures → nothing (no baseline)', () => {
    expect(evaluateAlerts([fail(), fail(), ok(4000)], cfg)).toEqual([]);
  });
  test('crossing below my price alerts once, not every day it stays below', () => {
    expect(evaluateAlerts([ok(5200), ok(4900)], cfg).map((a) => a.type)).toEqual(['below_my_price']);
    expect(evaluateAlerts([ok(5200), ok(4900), ok(4800)], cfg).map((a) => a.type)).toEqual([]);
    // Reaching the target exactly counts (same as the dashboard's "en tu objetivo").
    expect(evaluateAlerts([ok(5200), ok(cfg.myPriceCents!)], cfg).map((a) => a.type)).toEqual(['below_my_price']);
    expect(evaluateAlerts([ok(cfg.myPriceCents!), ok(4900)], cfg).map((a) => a.type)).toEqual([]);
  });
  test('drop ≥ X % vs last ok check, skipping failed days', () => {
    const r = evaluateAlerts([ok(10000), fail(), ok(8900)], { ...cfg, myPriceCents: null });
    expect(r).toEqual([{ type: 'price_drop', priceCents: 8900, currency: 'UYU', previousCents: 10000, previousCurrency: 'UYU', dropPct: 11 }]);
    expect(evaluateAlerts([ok(10000), ok(9100)], { ...cfg, myPriceCents: null })).toEqual([]);
    expect(evaluateAlerts([ok(10000), ok(9000)], { ...cfg, myPriceCents: null }).map((a) => a.type)).toEqual(['price_drop']);
  });
  test('currency change never produces a fake -97 % drop', () => {
    expect(evaluateAlerts([ok(1299000, 'unknown', 'UYU'), ok(29900, 'unknown', 'USD')], cfg)).toEqual([]);
    expect(evaluateAlerts([ok(29900, 'unknown', 'USD'), ok(1299000, 'unknown', 'UYU')], cfg)).toEqual([]);
  });
  test('stock compares against the last known state; unknown in between is ignored', () => {
    expect(evaluateAlerts([ok(6000, 'in'), ok(6000, 'unknown'), ok(6000, 'in')], cfg)).toEqual([]);
    expect(evaluateAlerts([ok(6000, 'in'), ok(6000, 'unknown'), ok(6000, 'out')], cfg)).toEqual([{ type: 'out_of_stock' }]);
    expect(evaluateAlerts([ok(6000, 'out'), ok(6000, 'in')], cfg)).toEqual([{ type: 'back_in_stock' }]);
  });
  test('failing alerts only on the day the streak reaches N', () => {
    const h = [ok(6000), fail(), fail()];
    expect(evaluateAlerts(h, cfg)).toEqual([]);
    h.push(fail());
    expect(evaluateAlerts(h, cfg)).toEqual([{ type: 'failing', days: 3 }]);
    h.push(fail());
    expect(evaluateAlerts(h, cfg)).toEqual([]);
  });
  test('no history → nothing', () => {
    expect(evaluateAlerts([], cfg)).toEqual([]);
  });
});
