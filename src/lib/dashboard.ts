import { formatCents } from './money';
import { parseSize, sameSize, storeSizeFor, unitPrice, type Size, type UnitPrice } from './sizes';
import { daysBetween, minusDays } from './dates';
import { isStoreId, STORES, type StoreId } from './stores';
import type { Currency, ErrorKind, Stock } from './types';

// Pure: what the dashboard and the product page show, computed from rows the queries load.

export type ProductRow = { id: number; name: string; ean: string | null; myPriceCents: number | null; currency: Currency; kind?: string | null };
export type ListingRow = { id: number; productId: number; store: string; ref: string; pageUrl: string | null; active: boolean };
export type CheckRow = {
  listingId: number;
  checkedOn: string;
  ok: boolean;
  priceCents: number | null;
  currency: Currency | null;
  stock: Stock | null;
  error: string | null;
  name?: string | null; // as the store shows it (ok checks; null before it was saved)
  regularCents?: number | null; // usual price when this one is an offer
};

/** A price older than this is shown greyed out and never used as "the cheapest". */
export const STALE_DAYS = 3;
export const SPARK_DAYS = 30;

export type ListingStatus = {
  listing: ListingRow;
  storeName: string;
  lastOk: CheckRow | null; // latest ok check
  last: CheckRow | null; // latest check of any kind
  fresh: boolean; // lastOk is recent enough to compare
  storeSize: Size | null; // size in the store's own name (null: unknown)
  sizeMismatch: boolean; // the store sells another presentation than the product's name says
  comparable: boolean; // fresh, in the product's currency, and not another size
};

// For a shopper: the product's own price (myPriceCents) is a target, "tell me when it's below this".
export type Verdict = 'target-reached' | 'above-target' | 'no-target' | 'no-data';

export type ProductSummary = {
  product: ProductRow;
  listings: ListingStatus[]; // every active store (shown even if it isn't one of "my stores")
  mine: ListingStatus[]; // comparable prices in my stores: the ones "cheapest" and the list use
  cheapest: ListingStatus | null;
  tiedWithCheapest: number; // other comparable listings at exactly the cheapest price
  savingsCents: number | null; // priciest − cheapest among my stores (null with fewer than 2)
  targetGapCents: number | null; // cheapest − target; ≤ 0 = target reached
  verdict: Verdict;
  size: Size | null; // from the product name ("1 kg", "500 g", "6 x 1,5 L")
  unit: UnitPrice | null; // cheapest price per kg / L / unit
  failing: number; // active listings whose latest check failed
  spark: (number | null)[]; // cheapest competitor per day, SPARK_DAYS long, oldest first
};

const storeOrder = (s: string) => (isStoreId(s) ? Object.keys(STORES).indexOf(s) : 99);
export const storeName = (s: string) => (isStoreId(s) ? STORES[s as StoreId].name : s);

/** checks may come in any order. */
export function listingStatus(listing: ListingRow, checks: CheckRow[], currency: Currency, today: string, productSize: Size | null = null): ListingStatus {
  let last: CheckRow | null = null;
  let lastOk: CheckRow | null = null;
  let lastNamed: CheckRow | null = null; // a day without a name keeps the size known before
  for (const c of checks) {
    if (c.listingId !== listing.id) continue;
    if (c.ok && c.name && (!lastNamed || c.checkedOn > lastNamed.checkedOn)) lastNamed = c;
    if (!last || c.checkedOn > last.checkedOn) last = c;
    if (c.ok && c.priceCents != null && (!lastOk || c.checkedOn > lastOk.checkedOn)) lastOk = c;
  }
  const fresh = !!lastOk && daysBetween(lastOk.checkedOn, today) <= STALE_DAYS;
  const storeSize = lastNamed?.name ? storeSizeFor(lastNamed.name, productSize) : null;
  // 500 g where the product is 1 kg: its price isn't comparable (and must never be "the cheapest").
  const sizeMismatch = sameSize(productSize, storeSize) === false;
  return {
    listing,
    storeName: storeName(listing.store),
    last,
    lastOk,
    fresh,
    storeSize,
    sizeMismatch,
    comparable: fresh && lastOk!.currency === currency && !sizeMismatch,
  };
}

export function verdictFor(targetCents: number | null, cheapestCents: number | null): Verdict {
  if (cheapestCents == null) return 'no-data';
  if (targetCents == null) return 'no-target';
  return cheapestCents <= targetCents ? 'target-reached' : 'above-target';
}

/** Per day, the cheapest ok price in `currency` among the given listings (null = no data that day). */
export function dailyMin(listingIds: number[], checks: CheckRow[], currency: Currency, days: string[]): (number | null)[] {
  const ids = new Set(listingIds);
  const byDay = new Map<string, number>();
  for (const c of checks) {
    if (!ids.has(c.listingId) || !c.ok || c.priceCents == null || c.currency !== currency) continue;
    const cur = byDay.get(c.checkedOn);
    if (cur == null || c.priceCents < cur) byDay.set(c.checkedOn, c.priceCents);
  }
  return days.map((d) => byDay.get(d) ?? null);
}

/** The n days ending today, oldest first. */
export function lastDays(today: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => minusDays(today, n - 1 - i));
}

/** `myStores`: the stores this shopper can buy at (null = all). */
export function summarizeProduct(
  product: ProductRow,
  listings: ListingRow[],
  checks: CheckRow[],
  today: string,
  myStores: ReadonlySet<string> | null = null,
): ProductSummary {
  const active = listings
    .filter((l) => l.productId === product.id && l.active)
    .sort((a, b) => storeOrder(a.store) - storeOrder(b.store));
  const size = parseSize(product.name);
  const statuses = active.map((l) => listingStatus(l, checks, product.currency, today, size));
  const mine = statuses.filter((s) => s.comparable && (!myStores || myStores.has(s.listing.store)));
  let cheapest: ListingStatus | null = null;
  let priciest: ListingStatus | null = null;
  for (const s of mine) {
    if (!cheapest || s.lastOk!.priceCents! < cheapest.lastOk!.priceCents!) cheapest = s;
    if (!priciest || s.lastOk!.priceCents! > priciest.lastOk!.priceCents!) priciest = s;
  }
  const cheapestCents = cheapest?.lastOk?.priceCents ?? null;
  const tiedWithCheapest = mine.filter((s) => s !== cheapest && s.lastOk!.priceCents === cheapestCents).length;
  return {
    product,
    listings: statuses,
    mine,
    cheapest,
    tiedWithCheapest,
    savingsCents: mine.length >= 2 ? priciest!.lastOk!.priceCents! - cheapestCents! : null,
    targetGapCents: product.myPriceCents != null && cheapestCents != null ? cheapestCents - product.myPriceCents : null,
    verdict: verdictFor(product.myPriceCents, cheapestCents),
    size,
    unit: cheapest ? unitPrice(cheapestCents!, cheapest.storeSize ?? size) : null, // the store's own size when known
    failing: statuses.filter((s) => s.last && !s.last.ok).length,
    spark: dailyMin(
      statuses.filter((s) => !myStores || myStores.has(s.listing.store)).map((s) => s.listing.id),
      checks.filter((c) => !(c.name && sameSize(size, storeSizeFor(c.name, size)) === false)), // per day: that day's size
      product.currency,
      lastDays(today, SPARK_DAYS),
    ),
  };
}

/** "+12,5 %" / "−3 %" / "0 %" (one decimal only when it matters; real minus sign). */
export function formatPct(pct: number): string {
  const r = Math.round(pct * 10) / 10;
  if (r === 0) return pct === 0 ? '0 %' : `${pct > 0 ? '+' : '−'}<0,1 %`;
  const abs = Math.abs(r).toLocaleString('es-UY', { maximumFractionDigits: 1 });
  return `${r > 0 ? '+' : '−'}${abs} %`;
}

const ERROR_TEXT: Record<ErrorKind | 'db', string> = {
  blocked: 'la tienda bloqueó la consulta',
  robots: 'robots.txt no lo permite',
  not_found: 'producto no encontrado',
  http: 'error de la tienda',
  timeout: 'la tienda no respondió a tiempo',
  network: 'error de red',
  unsafe_url: 'dirección no permitida',
  parse: 'no se pudo leer el precio',
  db: 'error al guardar',
};

export function errorText(error: string | null): string {
  return (error && ERROR_TEXT[error as ErrorKind]) || 'error';
}

export const STOCK_TEXT: Record<Stock, string> = { in: 'Hay stock', out: 'Sin stock', unknown: '—' };

/** Verdict for a shopper: `short` fits a phone, `rest` completes it. The icon + words carry the meaning, not only the color. */
export function verdictText(
  s: Pick<ProductSummary, 'verdict' | 'targetGapCents' | 'savingsCents' | 'product' | 'listings'>,
): { icon: string; short: string; rest: string; text: string; tone: 'good' | 'bad' | 'neutral' } {
  const v = (icon: string, short: string, rest: string, tone: 'good' | 'bad' | 'neutral') => ({ icon, short, rest, text: short + rest, tone });
  const money = (c: number) => formatCents(c, s.product.currency);
  switch (s.verdict) {
    case 'target-reached':
      return v('🎯', 'en tu objetivo', s.targetGapCents! < 0 ? ` (${money(-s.targetGapCents!)} abajo)` : '', 'good');
    case 'above-target':
      return v('▲', `${money(s.targetGapCents!)} arriba`, ' de tu objetivo', 'neutral');
    case 'no-target':
      if (s.savingsCents == null) return v('·', 'una sola tienda', '', 'neutral');
      if (s.savingsCents === 0) return v('＝', 'mismo precio', ' en todas', 'neutral');
      return v('▼', `ahorrás ${money(s.savingsCents)}`, ' frente a la más cara', 'good');
    case 'no-data':
      // Prices exist, just not in my stores: say so instead of "no data".
      return s.listings.some((l) => l.comparable) ? v('·', 'sin precio', ' en tus tiendas', 'neutral') : v('·', 'sin datos', ' recientes', 'neutral');
  }
}
