import type { AstroCookies } from 'astro';
import type { ListingStatus, ProductSummary } from './dashboard';
import { isStoreId, STORES, type StoreId } from './stores';

// Each visitor's own choices: which stores they can buy at, and their shopping list. Pure
// parsing/serializing + the basket totals; prefs.ts loads and saves them (cookies or database).

export const STORES_COOKIE = 'mis_tiendas';
export const LIST_COOKIE = 'mi_lista';
export const DONE_COOKIE = 'mis_tachados';
export const MAX_QTY = 99;
const MAX_ITEMS = 200;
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

export type ListState = { list: Map<number, number>; done: Set<number> };

/** One tap on the list, "tick:12". Returns the new state, or null for anything unknown. */
export function applyItemOp(state: ListState, raw: string): ListState | null {
  const m = /^(add|inc|dec|remove|tick|untick|sweep|clear):(\d{1,9})$/.exec(raw);
  if (!m) return null;
  const [op, id] = [m[1], Number(m[2])];
  const list = new Map(state.list);
  const done = new Set(state.done);
  const qty = list.get(id);
  if (op === 'clear') list.clear();
  else if (op === 'sweep') for (const d of done) list.delete(d);
  else if (op === 'add') {
    if (id > 0 && qty === undefined && list.size < MAX_ITEMS) list.set(id, 1);
  } else if (qty !== undefined) {
    if (op === 'inc') list.set(id, Math.min(qty + 1, MAX_QTY));
    if (op === 'dec') list.set(id, Math.max(qty - 1, 1));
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
export type StoreTotal = { store: StoreId; name: string; totalCents: number; missing: string[] };
export type Basket = {
  items: BasketItem[];
  stores: StoreTotal[]; // one per store of mine that has at least one item, cheapest complete first
  bestSingle: StoreTotal | null; // cheapest store that has everything
  split: { totalCents: number; byStore: { store: StoreId; name: string; items: { id: number; name: string; qty: number; cents: number }[] }[]; missing: string[] };
  savingsCents: number | null; // bestSingle − split (buying each thing where it's cheapest)
  otherCurrency: string[]; // products priced in another currency: left out of the totals
};

const price = (s: ListingStatus) => s.lastOk!.priceCents!;

/**
 * Totals for a list, using only fresh prices in my stores (summary.mine, already filtered).
 * A store missing an item is shown with what's missing and never chosen as "everything here".
 */
export function computeBasket(summaries: ProductSummary[], list: Map<number, number>): Basket {
  const items: BasketItem[] = [];
  const otherCurrency: string[] = [];
  for (const summary of summaries) {
    const qty = list.get(summary.product.id);
    if (!qty) continue;
    if (summary.product.currency !== 'UYU') otherCurrency.push(summary.product.name);
    else items.push({ summary, qty });
  }

  const storeIds = new Set(items.flatMap((i) => i.summary.mine.map((s) => s.listing.store)));
  const stores: StoreTotal[] = [...storeIds].filter(isStoreId).map((store) => {
    let totalCents = 0;
    const missing: string[] = [];
    for (const { summary, qty } of items) {
      const s = summary.mine.find((m) => m.listing.store === store);
      if (s) totalCents += price(s) * qty;
      else missing.push(summary.product.name);
    }
    return { store, name: STORES[store].name, totalCents, missing };
  });
  stores.sort((a, b) => a.missing.length - b.missing.length || a.totalCents - b.totalCents);
  const bestSingle = stores.find((s) => s.missing.length === 0) ?? null;

  const byStore = new Map<StoreId, Basket['split']['byStore'][number]>();
  const missing: string[] = [];
  let totalCents = 0;
  for (const { summary, qty } of items) {
    // On a tie, the store that has everything wins: no second trip for the same money.
    const tied = bestSingle && summary.mine.find((m) => m.listing.store === bestSingle.store && summary.cheapest && price(m) === price(summary.cheapest));
    const c = tied || summary.cheapest;
    if (!c || !isStoreId(c.listing.store)) {
      missing.push(summary.product.name);
      continue;
    }
    const store = c.listing.store;
    const group = byStore.get(store) ?? { store, name: STORES[store].name, items: [] };
    group.items.push({ id: summary.product.id, name: summary.product.name, qty, cents: price(c) * qty });
    byStore.set(store, group);
    totalCents += price(c) * qty;
  }
  const split = { totalCents, byStore: [...byStore.values()].sort((a, b) => b.items.length - a.items.length), missing };
  const savingsCents = bestSingle && missing.length === 0 ? bestSingle.totalCents - totalCents : null;
  return { items, stores, bestSingle, split, savingsCents, otherCurrency };
}
