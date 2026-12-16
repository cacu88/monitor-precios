/** GTIN-8/12/13/14 check digit (GS1 mod 10). */
export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/**
 * Normalize to GTIN-13 when possible: Disco-group pages give 14 digits with a leading 0
 * ("07730114000575"), VTEX gives 13. Returns null for anything that isn't a valid GTIN.
 */
export function normalizeGtin(raw: unknown): string | null {
  const code = String(raw ?? '').replace(/\s/g, '');
  if (!isValidGtin(code)) return null;
  if (code.length === 14 && code.startsWith('0')) return code.slice(1);
  if (code.length === 12) return '0' + code; // UPC-A → EAN-13
  return code;
}
