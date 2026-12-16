import { describe, expect, test } from 'bun:test';
import { decimalToCents, formatCents, minorUnitsToCents, parseUyPrice, toCurrency } from '../src/lib/money';
import { isValidGtin, normalizeGtin } from '../src/lib/gtin';
import { daysBetween, todayInMontevideo } from '../src/lib/dates';
import { ParseError } from '../src/lib/types';

describe('decimalToCents', () => {
  test('numbers without float drift', () => {
    expect(decimalToCents(309)).toBe(30900);
    expect(decimalToCents(109.9)).toBe(10990);
    expect(decimalToCents(4442.55)).toBe(444255);
    expect(decimalToCents(0.1 + 0.2)).toBe(30);
  });
  test('strict decimal strings use dot as decimal point', () => {
    expect(decimalToCents('12990.00')).toBe(1299000);
    expect(decimalToCents('12990.5')).toBe(1299050);
    expect(decimalToCents('198')).toBe(19800);
  });
  test('ambiguous "12.990" is refused (decimal or UY thousands?); localized text uses the UY parser', () => {
    expect(() => decimalToCents('12.990')).toThrow(/ambiguous/);
    expect(() => decimalToCents('198.500')).toThrow(/ambiguous/); // never 19.850.000 cents
    expect(decimalToCents('12990.500')).toBe(1299050);
    expect(decimalToCents('1099.995')).toBe(110000); // more than 2 decimals: rounded half up
    expect(decimalToCents('$ 1.082,50')).toBe(108250);
  });
  test('rejects zero, negatives, NaN and absurd values', () => {
    for (const v of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 2_000_000]) expect(() => decimalToCents(v)).toThrow(ParseError);
    expect(() => decimalToCents('gratis')).toThrow(ParseError);
  });
});

describe('parseUyPrice', () => {
  test('currencies and separators', () => {
    expect(parseUyPrice('$ 12.990')).toEqual({ cents: 1299000, currency: 'UYU' });
    expect(parseUyPrice('U$S 299')).toEqual({ cents: 29900, currency: 'USD' });
    expect(parseUyPrice('12.990,00')).toEqual({ cents: 1299000, currency: null });
    expect(parseUyPrice('Precio: $1.082 IVA inc.')).toEqual({ cents: 108200, currency: 'UYU' });
  });
  test('refuses foreign or partial number formats instead of reading a fragment', () => {
    for (const t of ['$ 1,299.00', '12990.500', '1.2345', 'sin precio']) expect(() => parseUyPrice(t)).toThrow(ParseError);
  });
});

describe('minorUnitsToCents / toCurrency / formatCents', () => {
  test('WooCommerce minor units', () => {
    expect(minorUnitsToCents('2800', 2)).toBe(2800);
    expect(minorUnitsToCents('28', 0)).toBe(2800);
    expect(minorUnitsToCents('28000', 3)).toBe(2800);
    expect(() => minorUnitsToCents('28.5', 2)).toThrow(ParseError);
  });
  test('currency must be known', () => {
    expect(toCurrency('uyu')).toBe('UYU');
    expect(() => toCurrency('ARS')).toThrow(ParseError);
    expect(() => toCurrency(undefined)).toThrow(ParseError);
  });
  test('format', () => {
    expect(formatCents(19800)).toBe('$ 198');
    expect(formatCents(10990)).toBe('$ 109,90');
    expect(formatCents(29900, 'USD')).toBe('U$S 299');
  });
});

describe('gtin', () => {
  test('check digit', () => {
    expect(isValidGtin('7730114000575')).toBe(true);
    expect(isValidGtin('7730114000576')).toBe(false);
    expect(isValidGtin('07730114000575')).toBe(true);
  });
  test('Disco 14-digit with leading 0 → GTIN-13', () => {
    expect(normalizeGtin('07730114000575')).toBe('7730114000575');
    expect(normalizeGtin('7730241003654')).toBe('7730241003654');
    expect(normalizeGtin('123')).toBeNull();
    expect(normalizeGtin(null)).toBeNull();
  });
});

describe('dates', () => {
  test('Montevideo date, not UTC', () => {
    // 2026-12-17 01:30 UTC is still the 16th in Montevideo (UTC-3)
    expect(todayInMontevideo(new Date('2026-12-17T01:30:00Z'))).toBe('2026-12-16');
    expect(todayInMontevideo(new Date('2026-12-17T03:00:00Z'))).toBe('2026-12-17');
  });
  test('daysBetween', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
  });
});
