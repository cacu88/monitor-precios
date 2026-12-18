import type { AstroCookies } from 'astro';
import type { ListingStatus, ProductSummary } from './dashboard';
import { bestPromo, discountCents, type Promo } from './promos';
import { lineCents, normalizeQty, weighOf, type Weigh } from './weight';
import { isStoreId, STORES, type StoreId } from './stores';

// Each visitor's own choices: which stores they can buy at, and their shopping list. Pure
// parsing/serializing + the basket totals; prefs.ts loads and saves them (cookies or database).

export const STORES_COOKIE = 'mis_tiendas';
export const LIST_COOKIE = 'mi_lista';
export const DONE_COOKIE = 'mis_tachados';
export const DAY_COOKIE = 'dia_de_compra';
export const KEEP_COOKIE = 'no_cambiar'; // list items she doesn't want swapped
export const SKIP_COOKIE = 'no_proponer'; // products never to propose as a swap
export const MAX_QTY = 99;
export const MAX_ITEMS = 200;
const YEAR = 60 * 60 * 24 * 365;

/** "revoltijo,eldorado" → those stores; missing, empty or nothing valid → null (= every store). */
export function parseMyStores(raw: string | undefined): Set<StoreId> | null {
  const ids = (raw ?? '').split(',').filter(isStoreId) as StoreId[];
  return ids.length ? new Set(ids) : null;
}

export function serializeMyStores(ids: Iterable<string>): string {
  const set = new Set([...ids].filter(isStoreId));
  // Every store chosen = no filter.
  return set.size === Object.keys(STORES).length ? '' : Object.keys(STORES).filter((s) => set.has(s as StoreId)).join(',');
}

/** "12:2,10:1" → product id → quantity (1..99). Anything malformed is dropped. */
export function parseList(raw: string | undefined): Map<number, number> {
  const list = new Map<number, number>();
  for (const part of (raw ?? '').slice(0, 4096).split(',', MAX_ITEMS)) {
    const m = /^(\d{1,9}):(\d{1,2})$/.exec(part);
    if (!m) continue;
    const qty = Number(m[2]);
    if (Number(m[1]) >= 1 && qty >= 1 && qty <= MAX_QTY) list.set(Number(m[1]), qty);
  }
  return list;
}

export function serializeList(list: Map<number, number>): string {
  return [...list]
    .filter(([id, q]) => Number.isInteger(id) && id > 0 && Number.isInteger(q) && q >= 1 && q <= MAX_QTY)
    .slice(0, MAX_ITEMS)
    .map(([id, q]) => `${id}:${q}`)
    .join(',');
}

/** "12,10" → product ids crossed out in the list. */
export function parseDone(raw: string | undefined): Set<number> {
  return new Set((raw ?? '').slice(0, 4096).split(',', MAX_ITEMS).filter((s) => /^[1-9]\d{0,8}$/.test(s)).map(Number));
}

/** The weekday the shopping is planned for ("1" = Monday, 0 = Sunday); null = today. */
export function parseDay(raw: string | undefined): number | null {
  return raw && /^[0-6]$/.test(raw) ? Number(raw) : null;
}

export type ListState = { list: Map<number, number>; done: Set<number> };

/** One tap on the list, "tick:12". Returns the new state, or null for anything unknown. */
export function applyItemOp(state: ListState, raw: string, weighFor: (id: number) => Weigh | null = () => null): ListState | null {
  const m = /^(add|inc|dec|remove|tick|untick|sweep|clear):(\d{1,9})$/.exec(raw);
  if (!m) return null;
  const [op, id] = [m[1], Number(m[2])];
  const list = new Map(state.list);
  const done = new Set(state.done);
  const qty = list.get(id);
  if (op === 'clear') list.clear();
  else if (op === 'sweep') for (const d of done) list.delete(d);
  else if (op === 'add') {
    if (id > 0 && qty === undefined && list.size < MAX_ITEMS) list.set(id, weighFor(id)?.start ?? 1);
  } else if (qty !== undefined) {
    // Weighed things move by their step (250 g of meat, 100 g of cold cuts), never below one step.
    const weigh = weighFor(id);
    const step = weigh?.step ?? 1;
    const now = normalizeQty(qty, weigh);
    if (op === 'inc') list.set(id, now + step <= MAX_QTY ? now + step : now);
    if (op === 'dec') list.set(id, Math.max(now - step, step));
    if (op === 'remove') list.delete(id);
    if (op === 'tick') done.add(id);
    if (op === 'untick') done.delete(id);
  }
  for (const d of done) if (!list.has(d)) done.delete(d);
  return { list, done };
}

export function writeCookie(cookies: AstroCookies, name: string, value: string, secure: boolean) {
  if (!value) return cookies.delete(name, { path: '/' });
  cookies.set(name, value, { path: '/', maxAge: YEAR, httpOnly: true, sameSite: 'lax', secure });
}

export type BasketItem = { summary: ProductSummary; qty: number };
// subtotal: shelf prices; discount: the store's promo of the shopping day; total: what's paid.
export type StoreTotal = { store: StoreId; name: string; subtotalCents: number; discountCents: number; totalCents: number; promo: Promo | null; missing: string[] };
export type StoreGroup = { store: StoreId; name: string; subtotalCents: number; discountCents: number; promo: Promo | null; items: { id: number; name: string; qty: number; cents: number }[] };
export type Basket = {
  items: BasketItem[];
  stores: StoreTotal[]; // one per store of mine that has at least one item, cheapest complete first
  bestSingle: StoreTotal | null; // cheapest store that has everything
  split: { totalCents: number; discountCents: number; byStore: StoreGroup[]; missing: string[] };
  savingsCents: number | null; // bestSingle − split (buying each thing where it's cheapest)
  otherCurrency: string[]; // products priced in another currency: left out of the totals
};

const price = (s: ListingStatus) => s.lastOk!.priceCents!;

/**
 * Totals for a list, using only fresh prices in my stores (summary.mine, already filtered).
 * A store missing an item is shown with what's missing and never chosen as "everything here".
 * promoFor gives each store's promo on the shopping day: where each thing is cheapest is decided
 * with that percent taken off (the cap is only applied to the totals, it can't move an item).
 */
export function computeBasket(summaries: ProductSummary[], list: Map<number, number>, promosFor: (store: StoreId) => Promo[] = () => []): Basket {
  const items: BasketItem[] = [];
  const otherCurrency: string[] = [];
  for (const summary of summaries) {
    const qty = list.get(summary.product.id);
    if (!qty) continue;
    if (summary.product.currency !== 'UYU') otherCurrency.push(summary.product.name);
    else items.push({ summary, qty: normalizeQty(qty, weighOf(summary.product)) });
  }
  const promos = new Map<StoreId, Promo[]>();
  const promosOf = (store: StoreId) => promos.get(store) ?? promos.set(store, promosFor(store)).get(store)!;
  // Per item, the best percent of the day decides (integers: equal prices stay equal).
  const effective = (s: ListingStatus) => price(s) * (100 - (bestPromo(promosOf(s.listing.store as StoreId))?.percent ?? 0));
  const withPromo = (store: StoreId, subtotalCents: number) => {
    const promo = bestPromo(promosOf(store), subtotalCents);
    const discount = discountCents(subtotalCents, promo);
    return { promo, discountCents: discount };
  };

  const storeIds = new Set(items.flatMap((i) => i.summary.mine.map((s) => s.listing.store)));
  const stores: StoreTotal[] = [...storeIds].filter(isStoreId).map((store) => {
    let subtotalCents = 0;
    const missing: string[] = [];
    for (const { summary, qty } of items) {
      const s = summary.mine.find((m) => m.listing.store === store);
      if (s) subtotalCents += lineCents(price(s), qty, weighOf(summary.product));
      else missing.push(summary.product.name);
    }
    const { promo, discountCents: discount } = withPromo(store, subtotalCents);
    return { store, name: STORES[store].name, subtotalCents, discountCents: discount, totalCents: subtotalCents - discount, promo, missing };
  });
  stores.sort((a, b) => a.missing.length - b.missing.length || a.totalCents - b.totalCents);
  const bestSingle = stores.find((s) => s.missing.length === 0) ?? null;

  const byStore = new Map<StoreId, StoreGroup>();
  const missing: string[] = [];
  for (const { summary, qty } of items) {
    const options = summary.mine.filter((m) => isStoreId(m.listing.store));
    // Cheapest after the day's promo; on a tie the store that has everything wins (no second
    // trip for the same money), then the lower shelf price.
    const c = options.sort((a, b) => effective(a) - effective(b) || Number(b.listing.store === bestSingle?.store) - Number(a.listing.store === bestSingle?.store) || price(a) - price(b))[0];
    if (!c) {
      missing.push(summary.product.name);
      continue;
    }
    const store = c.listing.store as StoreId;
    const group = byStore.get(store) ?? { store, name: STORES[store].name, subtotalCents: 0, discountCents: 0, promo: null, items: [] };
    const cents = lineCents(price(c), qty, weighOf(summary.product));
    group.items.push({ id: summary.product.id, name: summary.product.name, qty, cents });
    group.subtotalCents += cents;
    byStore.set(store, group);
  }
  for (const g of byStore.values()) Object.assign(g, withPromo(g.store, g.subtotalCents));
  let groups = [...byStore.values()].sort((a, b) => b.items.length - a.items.length);
  // A capped promo can pull items to a store and then stop paying off: if one store with
  // everything comes out cheaper (or the same), that's the recommendation.
  const splitTotal = groups.reduce((n, g) => n + g.subtotalCents - g.discountCents, 0);
  if (bestSingle && missing.length === 0 && groups.length && bestSingle.totalCents <= splitTotal && !(groups.length === 1 && groups[0].store === bestSingle.store)) {
    const store = bestSingle.store;
    const one: StoreGroup = { store, name: bestSingle.name, subtotalCents: bestSingle.subtotalCents, discountCents: bestSingle.discountCents, promo: bestSingle.promo, items: [] };
    for (const { summary, qty } of items) {
      const s = summary.mine.find((m) => m.listing.store === store)!;
      one.items.push({ id: summary.product.id, name: summary.product.name, qty, cents: lineCents(price(s), qty, weighOf(summary.product)) });
    }
    groups = [one];
  }
  const discount = groups.reduce((n, g) => n + g.discountCents, 0);
  const totalCents = groups.reduce((n, g) => n + g.subtotalCents, 0) - discount;
  const split = { totalCents, discountCents: discount, byStore: groups, missing };
  const savingsCents = bestSingle && missing.length === 0 ? bestSingle.totalCents - totalCents : null;
  return { items, stores, bestSingle, split, savingsCents, otherCurrency };
}
