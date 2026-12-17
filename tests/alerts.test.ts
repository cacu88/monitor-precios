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

  test('size change ("shrinkflation"): 1 kg → 900 g at the same price is +11,1 % per kg', () => {
    const named = (price: number, name: string | null): CheckRow => ({ ...ok(price), name });
    const a = evaluateAlerts([named(6000, 'ARROZ X 1 KG.'), named(6000, 'ARROZ X 900 GRS.')], { ...cfg, myPriceCents: null });
    expect(a).toEqual([{ type: 'size_change', previousSize: '1 kg', newSize: '900 g', unitChangePct: 11.1 }]);
    // Same size written differently, unknown sizes, or no earlier name (rows from before names were saved): nothing.
    expect(evaluateAlerts([named(6000, 'Arroz 1 kg'), named(6000, 'ARROZ 1000 G')], cfg).filter((x) => x.type === 'size_change')).toEqual([]);
    expect(evaluateAlerts([named(6000, 'Arroz'), named(6000, 'Arroz 900 g')], cfg).filter((x) => x.type === 'size_change')).toEqual([]);
    expect(evaluateAlerts([named(6000, null), named(6000, 'Arroz 900 g')], cfg).filter((x) => x.type === 'size_change')).toEqual([]);
    // Bigger package: also reported, cheaper per kg.
    expect(evaluateAlerts([named(5000, 'Arroz 1 kg'), named(9000, 'Arroz 2 kg')], { ...cfg, myPriceCents: null })).toEqual([
      { type: 'size_change', previousSize: '1 kg', newSize: '2 kg', unitChangePct: -10 },
    ]);
  });

  test('size change silences price alerts that day; a package flip-flopping alerts once', () => {
    const named = (price: number, name: string): CheckRow => ({ ...ok(price), name });
    const target = { ...cfg, myPriceCents: 5500 };
    // 1 kg at $ 60 → 900 g at $ 50: cheaper, under the target, −16,7 %… but +7,4 % per kg.
    const a = evaluateAlerts([named(6000, 'Arroz 1 kg'), named(5000, 'Arroz 900 g')], target);
    expect(a.map((x) => x.type)).toEqual(['size_change']);
    expect(a[0].unitChangePct).toBe(-7.4);
    const flip = [named(6000, 'Arroz 1 kg'), named(6000, 'Arroz 900 g'), named(6000, 'Arroz 1 kg'), named(6000, 'Arroz 900 g')];
    const perDay = flip.map((_, i) => evaluateAlerts(flip.slice(0, i + 1), { ...cfg, myPriceCents: null }).filter((x) => x.type === 'size_change').length);
    expect(perDay).toEqual([0, 1, 0, 0]);
  });
});
