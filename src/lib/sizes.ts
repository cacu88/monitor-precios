// Product sizes from names ("Arroz 1 kg", "ARROZ ... 1/2 KG.", "arroz-patna-500g", "Agua 6 x 1,5 L"),
// normalized to grams / millilitres / units so 1 kg = 1000 g and 1 L = 1000 cc. Pure: the admin page
// imports it in the browser too.

export type Size = { amount: number; unit: 'g' | 'ml' | 'u' };

const UNITS: Record<string, [Size['unit'], number]> = {
  kg: ['g', 1000], kgs: ['g', 1000], kilo: ['g', 1000], kilos: ['g', 1000],
  g: ['g', 1], gr: ['g', 1], grs: ['g', 1], gramos: ['g', 1],
  l: ['ml', 1000], lt: ['ml', 1000], lts: ['ml', 1000], litro: ['ml', 1000], litros: ['ml', 1000],
  ml: ['ml', 1], cc: ['ml', 1], cm3: ['ml', 1],
  un: ['u', 1], u: ['u', 1], unid: ['u', 1], unidades: ['u', 1],
};

// "1 1/2", "1/2", "1.000" (thousands), "1,5", "500".
const NUM = String.raw`(\d+\s+\d+\/\d+|\d+\/\d+|\d{1,3}(?:\.\d{3})+(?![\d,])|\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(kgs?|kilos?|grs?|gramos|g|lts?|litros?|l|ml|cc|cm3|unid|unidades|un|u)`;
const PACK = new RegExp(String.raw`(?:^|[^\p{L}\d])(\d+)\s*x\s*${NUM}\s*${UNIT}(?![\p{L}\d])`, 'iu');
const PACK_AFTER = new RegExp(String.raw`(?:^|[^\p{L}\d.,/])${NUM}\s*${UNIT}\.?\s*x\s*(\d+)(?![\p{L}\d])`, 'iu'); // "1,5 L x 6", "90 GRS. X 3 UN."
const WEIGHT = String.raw`(kgs?|kilos?|grs?|gramos|g|lts?|litros?|l|ml|cc|cm3)`;
const PACK_UNITS = new RegExp(String.raw`(?:^|[^\p{L}\d.,/])${NUM}\s*${WEIGHT}\.?\s*(\d+)\s*(?:unidades|unid|un|u)\.?(?![\p{L}\d])`, 'iu'); // "90 GRS. 3 UN."
const PACK_WORD = /(?:^|[^\p{L}])pack\s*(?:x|de)\s*(\d+)(?![\p{L}\d])/iu; // "Pack x3 jabón … 90 g"
const SINGLE = new RegExp(String.raw`(?:^|[^\p{L}\d.,/])${NUM}\s*${UNIT}(?![\p{L}\d])`, 'giu');

/**
 * Three digits after a separator are ambiguous, and stores write both: "1.000 cc" and "1,030 GRS."
 * are thousands, but nobody sells 1030 kg: in kilos and litres ("1.030 kg") they are decimals.
 */
function toNumber(raw: string, big: boolean): number {
  if (/^\d{1,3}[.,]\d{3}$/.test(raw)) return Number(raw.replace(/[.,]/, big ? '.' : ''));
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(raw);
  if (mixed) return Number(mixed[3]) ? Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]) : NaN;
  if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) return Number(raw.replaceAll('.', ''));
  if (raw.includes('/')) {
    const [a, b] = raw.split('/').map(Number);
    // "1/2 kg" is half a kilo, but "170/120 GRS." is the net weight and then the drained one.
    return b > 10 ? a : b ? a / b : NaN;
  }
  return Number(raw.replace(',', '.'));
}

// Sizes that aren't the package: a bonus ("+ 100 g gratis") and the drained weight
// ("peso escurrido 120 g", "P. Esc. 120 g"). Removed before reading the size.
const BONUS = new RegExp(String.raw`\+\s*${NUM}\s*${UNIT}(?![\p{L}\d])(\s*(gratis|free|de regalo))?`, 'giu');
const DRAINED = new RegExp(String.raw`(?<!\p{L})(peso\s+)?(escurrido|esc\.?|p\.\s*esc\.?|neto\s+escurrido)\s*:?\s*${NUM}\s*${UNIT}(?![\p{L}\d])`, 'giu');

/** The product's size, or null when the name has none ("tamaño no detectado"). Packs multiply. */
export function parseSize(name: string): Size | null {
  const text = name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[-_]/g, ' ').replace(DRAINED, ' ').replace(BONUS, ' ');
  const pack = PACK.exec(text);
  const after = pack ? null : (PACK_AFTER.exec(text) ?? PACK_UNITS.exec(text));
  const [count, num, unitText] = pack ? [pack[1], pack[2], pack[3]] : after ? [after[3], after[1], after[2]] : [];
  if (count && num && unitText) {
    const [unit, factor] = UNITS[unitText.toLowerCase()];
    const amount = Number(count) * toNumber(num, factor === 1000) * factor;
    if (Number.isFinite(amount) && amount > 0) return { amount: Math.round(amount * 100) / 100, unit };
  }
  // The last size in the name wins ("Fideos 3 minutos 500 g" → 500 g).
  let found: Size | null = null;
  let at = -1;
  for (const m of text.matchAll(SINGLE)) {
    const [unit, factor] = UNITS[m[2].toLowerCase()];
    const amount = toNumber(m[1], factor === 1000) * factor;
    if (Number.isFinite(amount) && amount > 0) [found, at] = [{ amount: Math.round(amount * 100) / 100, unit }, m.index];
  }
  // Only a pack named before the size: "330 GRS. (PACK X 3)" is the whole pack already.
  const word = found && PACK_WORD.exec(text);
  if (word && found && word.index < at) found = { amount: Math.round(found.amount * Number(word[1]) * 100) / 100, unit: found.unit };
  return found;
}

const ANY_PACK = /(?:^|[^\p{L}])pack\s*(?:x|de)\s*(\d+)(?![\p{L}\d])/iu;

/**
 * The size a store's name gives, read against the product's: "90gr Pack X3" is one bar in one
 * store and "330 GRS. (PACK X 3)" the whole pack in another, so when the plain reading doesn't
 * match, the pack count is tried too.
 */
export function storeSizeFor(storeName: string, productSize: Size | null): Size | null {
  const plain = parseSize(storeName);
  if (!plain || !productSize || sameSize(plain, productSize) !== false) return plain;
  const n = Number(ANY_PACK.exec(storeName.normalize('NFD').replace(/\p{M}/gu, '').replace(/[-_]/g, ' '))?.[1]);
  const times = n > 1 ? { amount: Math.round(plain.amount * n * 100) / 100, unit: plain.unit } : null;
  return times && sameSize(times, productSize) ? times : plain;
}

/** Same size within 2 % (a "1 kg" and a "1000 g" are the same; 500 g and 1 kg are not). */
export function sameSize(a: Size | null, b: Size | null): boolean | null {
  if (!a || !b) return null; // unknown
  // Kilos against litres: stores write the same yogurt as "1 kg" and "1 Lt", so the amount is
  // compared as if 1 g were 1 ml. Units ("6 u") are never weights or volumes.
  if (a.unit !== b.unit && (a.unit === 'u' || b.unit === 'u')) return false;
  return Math.abs(a.amount - b.amount) / Math.max(a.amount, b.amount) <= 0.02;
}

/** "1000 g" → "1 kg", "500 ml" → "500 ml", "6 u" → "6 u". */
export function formatSize(s: Size): string {
  if (s.unit === 'g' && s.amount >= 1000) return `${String(s.amount / 1000).replace('.', ',')} kg`;
  if (s.unit === 'ml' && s.amount >= 1000) return `${String(s.amount / 1000).replace('.', ',')} L`;
  return `${String(s.amount).replace('.', ',')} ${s.unit}`;
}

/** Words for comparing names: lowercase, no accents, letters/digits only, no size or filler words. */
const FILLER = new Set(['de', 'la', 'el', 'en', 'con', 'sin', 'x', 'y', 'para', 'tipo']);
export function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ') // store codes like "(GC1)"
    .replace(/[-_]/g, ' ')
    .replace(PACK, ' ')
    .replace(PACK_AFTER, ' ')
    .replace(SINGLE, ' ') // only the size goes: "8 años" vs "12 años" stay different, "500g" goes
    .split(/[^a-z0-9]+/)
    .filter((w) => (w.length > 1 || /^\d$/.test(w)) && !FILLER.has(w) && !UNITS[w]);
}

/** Dice coefficient of the words (0..1): extra words on either side lower it ("Leche" vs "Leche descremada"). */
export function nameSimilarity(a: string, b: string): number {
  const A = new Set(nameWords(a));
  const B = new Set(nameWords(b));
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return (2 * common) / (A.size + B.size);
}

export type UnitPrice = { cents: number; per: 'kg' | 'L' | 'u' };

/** Price per kg / L / unit: what lets a 5 kg bag and a 1 kg bag be compared. */
export function unitPrice(priceCents: number, size: Size | null): UnitPrice | null {
  if (!size || size.amount <= 0) return null;
  if (size.unit === 'g') return { cents: Math.round((priceCents * 1000) / size.amount), per: 'kg' };
  if (size.unit === 'ml') return { cents: Math.round((priceCents * 1000) / size.amount), per: 'L' };
  return { cents: Math.round(priceCents / size.amount), per: 'u' };
}

/**
 * Presentations of the same product (same name words, same kind of unit, e.g. "Arroz Blue Patna 1 kg"
 * and "… 500 g"): the ids of the cheapest per kg/L/u in each group of 2 or more.
 */
export function bestValue(items: { id: number; name: string; unit: UnitPrice | null; currency?: string }[]): Set<number> {
  return new Set(cheapestPerGroup(items, (it) => nameWords(it.name).join(' ')).keys());
}

/** Groups by key + unit kind + currency; in each group of 2 or more, the single cheapest per unit → group size. */
function cheapestPerGroup<T extends { id: number; unit: UnitPrice | null; currency?: string }>(items: T[], keyOf: (it: T) => string): Map<number, number> {
  const groups = new Map<string, { id: number; cents: number }[]>();
  for (const it of items) {
    const k = keyOf(it);
    if (!it.unit || !k) continue;
    const key = `${k}|${it.unit.per}|${it.currency ?? 'UYU'}`;
    groups.set(key, [...(groups.get(key) ?? []), { id: it.id, cents: it.unit.cents }]);
  }
  const best = new Map<number, number>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const min = Math.min(...g.map((x) => x.cents));
    const winners = g.filter((x) => x.cents === min);
    if (winners.length === 1) best.set(winners[0].id, g.length); // a tie isn't a recommendation
  }
  return best;
}

/**
 * "Fideos Las Acacias spaghetti 500 g" → "Fideos": the suggestion for a product's type.
 * "Pulpa de tomate …", "Galletitas al agua …" and "Papel higiénico …" keep the words that say what it is.
 */
export function guessKind(name: string): string {
  const w = nameWords(name)[0] ?? '';
  if (!w) return '';
  const words = name.split(/[^\p{L}\d]+/u).filter(Boolean);
  const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  // The word as written (keeps "Café"), found by its folded form.
  const i = Math.max(0, words.findIndex((x) => fold(x) === w));
  const next = words.slice(i + 1, i + 3).map((x) => x.toLowerCase());
  const kept = ['de', 'al'].includes(next[0]) && next[1] && /^\p{L}+$/u.test(next[1]) ? [words[i], ...next]
    : TWO_WORD.has(w) && next[0] && /^\p{L}+$/u.test(next[0]) ? [words[i], next[0]] : [words[i]];
  const text = kept.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}
const TWO_WORD = new Set(['papel']); // "Papel higiénico", "Papel de cocina"

/** The type used to compare: the one set in the admin, else the guess from the name. */
export function kindOf(p: { name: string; kind?: string | null }): string {
  return p.kind?.trim() || guessKind(p.name);
}

export const foldKind = (k: string) => k.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Cheapest per kg/L/u among products of the same type (any brand) → how many it beat + 1. */
export function bestOfKind(items: { id: number; name: string; kind?: string | null; unit: UnitPrice | null; currency?: string }[]): Map<number, number> {
  return cheapestPerGroup(items, (it) => foldKind(kindOf(it)));
}
