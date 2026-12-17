import { ParseError, type Currency } from './types';

/** Sanity range for a single product price: $0.01 … $1.000.000. */
export const MIN_CENTS = 1;
export const MAX_CENTS = 100_000_000;

export function assertSanePrice(cents: number): number {
  if (!Number.isInteger(cents) || cents < MIN_CENTS || cents > MAX_CENTS) {
    throw new ParseError(`price out of range: ${cents}`);
  }
  return cents;
}

/** "12990", "12990.5", "12990.00", "198.500" (dot = decimal point, as schema.org/JSON APIs use). */
const MACHINE_DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** Number or machine-formatted decimal string → integer cents, without float drift. */
export function decimalToCents(value: number | string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ParseError(`not a number: ${value}`);
    return assertSanePrice(Math.round(value * 100));
  }
  const s = value.trim();
  const m = s.match(MACHINE_DECIMAL);
  if (m) {
    const [, int, frac = ''] = m;
    // "12.990" could be 12,99 (decimal) or 12.990 (UY thousands): refuse instead of guessing.
    if (int.length <= 3 && frac.length === 3) throw new ParseError(`ambiguous price: ${s}`);
    const cents = Number(int) * 100 + Number(frac.slice(0, 2).padEnd(2, '0'));
    const roundUp = frac.length > 2 && Number(frac[2]) >= 5 ? 1 : 0;
    return assertSanePrice(cents + roundUp);
  }
  return parseUyPrice(s).cents;
}

/**
 * Human Uruguayan price text → cents: "$ 12.990", "12.990,50", "U$S 299", "$1.082".
 * Dot = thousands separator, comma = decimal separator.
 */
export function parseUyPrice(text: string): { cents: number; currency: Currency | null } {
  const currency: Currency | null = /U\$S|US\$|USD/i.test(text) ? 'USD' : /\$|UYU/.test(text) ? 'UYU' : null;
  // Whole number token only (no digit, dot or comma right before/after): "1,299.00" is not a UY price.
  const m = text.match(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?(?![\d.,])/);
  if (!m) throw new ParseError(`no price in: ${text}`);
  const int = m[1].replaceAll('.', '');
  const frac = m[2] ?? '';
  return { cents: assertSanePrice(Number(int) * 100 + Number(frac.padEnd(2, '0'))), currency };
}

/** Cents in an API's minor unit (WooCommerce gives "2800" with minor_unit 2) → cents. */
export function minorUnitsToCents(value: string | number, minorUnit: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || !Number.isInteger(minorUnit) || minorUnit < 0) {
    throw new ParseError(`bad minor units: ${value}/${minorUnit}`);
  }
  const cents = minorUnit >= 2 ? Math.round(n / 10 ** (minorUnit - 2)) : n * 10 ** (2 - minorUnit);
  return assertSanePrice(cents);
}

export function toCurrency(value: unknown): Currency {
  const v = String(value ?? '').trim().toUpperCase();
  if (v === 'UYU' || v === 'USD') return v;
  throw new ParseError(`unknown currency: ${String(value)}`);
}

/** 19800 → "$ 198"; 10990 → "$ 109,90". */
export function formatCents(cents: number, currency: Currency = 'UYU'): string {
  const sign = currency === 'USD' ? 'U$S' : '$';
  const int = Math.trunc(cents / 100).toLocaleString('es-UY');
  const frac = cents % 100;
  return `${sign} ${int}${frac ? ',' + String(frac).padStart(2, '0') : ''}`;
}

/** "$ 52/kg", "$ 1.290/L", "$ 12,50/u"; from $ 100 up, whole pesos ("$ 606/kg", not "$ 605,88/kg"). */
export function formatUnitPrice(u: { cents: number; per: string }, currency: Currency = 'UYU'): string {
  const cents = u.cents >= 10000 ? Math.round(u.cents / 100) * 100 : u.cents;
  return `${formatCents(cents, currency)}/${u.per}`;
}
