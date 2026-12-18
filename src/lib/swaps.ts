// "Buscar ahorros": for each thing in the list, another product of the same type that costs less
// per kg / L / unit in my stores (with the shopping day's promos). Only proposed: she accepts each.
import type { ProductSummary } from './dashboard';
import { foldKind, kindOf, unitPrice, type Size } from './sizes';
import { MAX_QTY } from './shopper';
import { weighOf } from './weight';

export type SwapSide = { id: number; name: string; qty: number; store: string; packCents: number; unitCents: number };
export type Swap = { from: SwapSide; to: SwapSide; per: 'kg' | 'L' | 'u'; savingCents: number; percent: number; more: boolean };

const MIN_SAVING_CENTS = 500; // $ 5 for the same amount: less isn't worth changing brands
const MIN_PERCENT = 3;

type Best = { s: ProductSummary; store: string; packCents: number; size: Size; unitCents: number; per: Swap['per'] };

/** The cheapest way to buy it in my stores, with the percent of the day's promo taken off. */
function bestOf(s: ProductSummary, percentOf: (store: string) => number): Best | null {
  if (s.product.currency !== 'UYU') return null;
  let best: Best | null = null;
  for (const m of s.mine) {
    const size = m.storeSize ?? s.size;
    const packCents = Math.round((m.lastOk!.priceCents! * (100 - percentOf(m.listing.store))) / 100);
    const unit = unitPrice(packCents, size);
    if (!unit || !size) continue;
    if (!best || unit.cents < best.unitCents) best = { s, store: m.listing.store, packCents, size, unitCents: unit.cents, per: unit.per };
  }
  return best;
}

/** kg / L / u in one pack: what "the same amount" is measured in. */
const perPack = (size: Size) => (size.unit === 'u' ? size.amount : size.amount / 1000);

/**
 * keep: products in the list she doesn't want swapped; skip: products never to propose.
 * The new quantity buys about the same amount (at least one pack); `more` = it's clearly more.
 */
export function suggestSwaps(summaries: ProductSummary[], list: Map<number, number>, percentOf: (store: string) => number, keep: Set<number>, skip: Set<number>): Swap[] {
  const all = summaries.map((s) => bestOf(s, percentOf)).filter((b): b is Best => b != null);
  const swaps: Swap[] = [];
  for (const from of all) {
    const qty = list.get(from.s.product.id);
    if (!qty || keep.has(from.s.product.id) || weighOf(from.s.product)) continue; // by weight: qty is grams, not packs
    const kind = foldKind(kindOf(from.s.product));
    const to = all
      .filter((b) => b.per === from.per && !weighOf(b.s.product) && !list.has(b.s.product.id) && !skip.has(b.s.product.id) && foldKind(kindOf(b.s.product)) === kind)
      .sort((a, b) => a.unitCents - b.unitCents)[0];
    if (!to) continue;
    const amount = perPack(from.size) * qty;
    const savingCents = Math.round((from.unitCents - to.unitCents) * amount);
    const percent = Math.round((1 - to.unitCents / from.unitCents) * 100);
    if (savingCents < MIN_SAVING_CENTS || percent < MIN_PERCENT) continue;
    const toQty = Math.min(MAX_QTY, Math.max(1, Math.round(amount / perPack(to.size))));
    const side = (b: Best, q: number): SwapSide => ({ id: b.s.product.id, name: b.s.product.name, qty: q, store: b.store, packCents: b.packCents, unitCents: b.unitCents });
    swaps.push({ from: side(from, qty), to: side(to, toQty), per: from.per, savingCents, percent, more: perPack(to.size) * toQty > amount * 1.25 });
  }
  return swaps.sort((a, b) => b.savingCents - a.savingCents);
}

/** "swap:12:30:2" → replace 12 by 2 of 30; null when it doesn't parse. */
export function parseSwapOp(raw: string): { from: number; to: number; qty: number } | null {
  const m = /^swap:(\d{1,9}):(\d{1,9}):(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const [from, to, qty] = m.slice(1).map(Number);
  return from > 0 && to > 0 && from !== to && qty >= 1 && qty <= MAX_QTY ? { from, to, qty } : null;
}
