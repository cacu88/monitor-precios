// Things sold by weight ("… (por kg)": meat, cold cuts, cheese at the counter). In the list their
// quantity counts 50 g steps, so "20" is 1 kg; prices stay per kg.
import { categoryOf } from './categories';
import { kindOf } from './sizes';

export const GRAMS_PER_STEP = 50;

export type Weigh = { step: number; start: number }; // in 50 g steps

/** Meat goes by 250 g and starts at 1 kg; cold cuts and cheese by 100 g, from 200 g. */
export function weighOf(p: { name: string; kind?: string | null }): Weigh | null {
  if (!/\(por kg\)/i.test(p.name)) return null;
  return categoryOf(kindOf(p), p.name) === 'Carnes' ? { step: 5, start: 20 } : { step: 2, start: 4 };
}

/**
 * Any saved quantity onto the product's grid: below one step it's an old entry (when "1" meant one
 * kilo or one unit), so it starts at the usual amount; otherwise the nearest step.
 */
export function normalizeQty(qty: number, weigh: Weigh | null): number {
  if (!weigh) return qty;
  if (qty < weigh.step) return weigh.start;
  return Math.max(weigh.step, Math.round(qty / weigh.step) * weigh.step);
}

/** Price of that quantity: per kg × kilos for weighed things, per unit × units for the rest. */
export function lineCents(unitCents: number, qty: number, weigh: Weigh | null): number {
  return weigh ? Math.round((unitCents * normalizeQty(qty, weigh) * GRAMS_PER_STEP) / 1000) : unitCents * qty;
}

/** 15 → "750 g"; 20 → "1 kg"; 25 → "1,25 kg". */
export function formatWeight(qty: number): string {
  const g = qty * GRAMS_PER_STEP;
  return g < 1000 ? `${g} g` : `${String(g / 1000).replace('.', ',')} kg`;
}

/** "Carne picada especial (por kg)" → "Carne picada especial": the weight says it already. */
export const weighedName = (name: string) => name.replace(/\s*\(por kg\)\s*/i, ' ').trim();
