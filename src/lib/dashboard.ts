import { daysBetween, minusDays } from './dates';
import { isStoreId, STORES, type StoreId } from './stores';
import type { Currency, ErrorKind, Stock } from './types';

// Pure: what the dashboard and the product page show, computed from rows the queries load.

export type ProductRow = { id: number; name: string; ean: string | null; myPriceCents: number | null; currency: Currency };
export type ListingRow = { id: number; productId: number; store: string; ref: string; pageUrl: string | null; active: boolean };
export type CheckRow = {
  listingId: number;
  checkedOn: string;
  ok: boolean;
  priceCents: number | null;
  currency: Currency | null;
  stock: Stock | null;
  error: string | null;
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
  comparable: boolean; // fresh and in the product's currency
};

export type Verdict = 'cheaper' | 'same' | 'pricier' | 'no-comparable' | 'no-own-price';

export type ProductSummary = {
  product: ProductRow;
  listings: ListingStatus[];
  cheapest: ListingStatus | null;
  tiedWithCheapest: number; // other comparable listings at exactly the cheapest price
  diffPct: number | null; // (mine - cheapest) / cheapest, in %; > 0 = I'm more expensive
  verdict: Verdict;
  failing: number; // active listings whose latest check failed
  spark: (number | null)[]; // cheapest competitor per day, SPARK_DAYS long, oldest first
};

const storeOrder = (s: string) => (isStoreId(s) ? Object.keys(STORES).indexOf(s) : 99);
export const storeName = (s: string) => (isStoreId(s) ? STORES[s as StoreId].name : s);

/** checks may come in any order. */
export function listingStatus(listing: ListingRow, checks: CheckRow[], currency: Currency, today: string): ListingStatus {
  let last: CheckRow | null = null;
  let lastOk: CheckRow | null = null;
  for (const c of checks) {
    if (c.listingId !== listing.id) continue;
    if (!last || c.checkedOn > last.checkedOn) last = c;
    if (c.ok && c.priceCents != null && (!lastOk || c.checkedOn > lastOk.checkedOn)) lastOk = c;
  }
  const fresh = !!lastOk && daysBetween(lastOk.checkedOn, today) <= STALE_DAYS;
  return { listing, storeName: storeName(listing.store), last, lastOk, fresh, comparable: fresh && lastOk!.currency === currency };
}

export function verdictFor(myPriceCents: number | null, cheapestCents: number | null): Verdict {
  if (myPriceCents == null) return 'no-own-price';
  if (cheapestCents == null) return 'no-comparable';
  if (myPriceCents < cheapestCents) return 'cheaper';
  return myPriceCents === cheapestCents ? 'same' : 'pricier';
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

export function summarizeProduct(product: ProductRow, listings: ListingRow[], checks: CheckRow[], today: string): ProductSummary {
  const active = listings
    .filter((l) => l.productId === product.id && l.active)
    .sort((a, b) => storeOrder(a.store) - storeOrder(b.store));
  const statuses = active.map((l) => listingStatus(l, checks, product.currency, today));
  let cheapest: ListingStatus | null = null;
  for (const s of statuses) {
    if (s.comparable && (!cheapest || s.lastOk!.priceCents! < cheapest.lastOk!.priceCents!)) cheapest = s;
  }
  const cheapestCents = cheapest?.lastOk?.priceCents ?? null;
  const tiedWithCheapest = statuses.filter((s) => s !== cheapest && s.comparable && s.lastOk!.priceCents === cheapestCents).length;
  const diffPct =
    product.myPriceCents != null && cheapestCents != null ? ((product.myPriceCents - cheapestCents) / cheapestCents) * 100 : null;
  return {
    product,
    listings: statuses,
    cheapest,
    tiedWithCheapest,
    diffPct,
    verdict: verdictFor(product.myPriceCents, cheapestCents),
    failing: statuses.filter((s) => s.last && !s.last.ok).length,
    spark: dailyMin(
      active.map((l) => l.id),
      checks,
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

/** Verdict for people: `short` fits a phone, `rest` completes it. The icon + words carry the meaning, not only the color. */
export function verdictText(s: Pick<ProductSummary, 'verdict' | 'diffPct'>): { icon: string; short: string; rest: string; text: string; tone: 'good' | 'bad' | 'neutral' } {
  const v = (icon: string, short: string, rest: string, tone: 'good' | 'bad' | 'neutral') => ({ icon, short, rest, text: short + rest, tone });
  switch (s.verdict) {
    case 'cheaper':
      return v('▼', formatPct(s.diffPct!), ' · sos el más barato', 'good');
    case 'same':
      return v('＝', 'igual', ' al más barato', 'neutral');
    case 'pricier':
      return v('▲', formatPct(s.diffPct!), ' sobre el más barato', 'bad');
    case 'no-comparable':
      return v('·', 'sin datos', ' para comparar', 'neutral');
    case 'no-own-price':
      return v('·', 'solo seguimiento', '', 'neutral');
  }
}
