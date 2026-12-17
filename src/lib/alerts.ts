import type { Currency, Stock } from './types';

/** One row of price_checks for a listing, ascending by date; the last one is today's. */
export type CheckRow = {
  checkedOn: string;
  ok: boolean;
  priceCents: number | null;
  currency: Currency | null;
  stock: Stock | null;
};

export type AlertType = 'below_my_price' | 'price_drop' | 'out_of_stock' | 'back_in_stock' | 'failing';

export type Alert = {
  type: AlertType;
  priceCents?: number;
  currency?: Currency; // of priceCents (today's check)
  previousCents?: number;
  previousCurrency?: Currency; // of previousCents (last ok check), may differ for below_my_price
  dropPct?: number;
  days?: number;
};

export type AlertConfig = {
  myPriceCents: number | null;
  myCurrency: Currency;
  dropPct: number; // e.g. 10 → alert on a drop of 10 % or more
  failingDays: number; // e.g. 3
};

/**
 * Pure rules (Gemini/DeepSeek plan reviews):
 * - nothing on the first ok check ever (no baseline);
 * - below_my_price only when it crosses below (previous ok check wasn't below);
 * - price_drop vs the last ok check, same currency only;
 * - stock changes vs the last *known* stock (in/out), 'unknown' ignored;
 * - failing only on the day the streak of failed checks reaches exactly N.
 */
export function evaluateAlerts(history: CheckRow[], cfg: AlertConfig): Alert[] {
  const today = history.at(-1);
  if (!today) return [];
  const before = history.slice(0, -1);

  if (!today.ok) {
    let streak = 0;
    for (let i = history.length - 1; i >= 0 && !history[i].ok; i--) streak++;
    return streak === cfg.failingDays ? [{ type: 'failing', days: streak }] : [];
  }

  const alerts: Alert[] = [];
  const prevOk = before.findLast((r) => r.ok && r.priceCents != null);
  if (!prevOk || today.priceCents == null) return alerts;
  const price = today.priceCents;
  const prev = prevOk.priceCents!;

  const my = cfg.myPriceCents;
  if (my != null && today.currency === cfg.myCurrency && price <= my) {
    const wasBelow = prevOk.currency === cfg.myCurrency && prev <= my; // reached = at or below the target, like the dashboard
    if (!wasBelow) {
      alerts.push({ type: 'below_my_price', priceCents: price, currency: today.currency, previousCents: prev, previousCurrency: prevOk.currency ?? undefined });
    }
  }

  if (prevOk.currency === today.currency && price < prev && (prev - price) * 100 >= cfg.dropPct * prev) {
    const currency = today.currency ?? undefined;
    alerts.push({ type: 'price_drop', priceCents: price, currency, previousCents: prev, previousCurrency: currency, dropPct: Math.round(((prev - price) * 1000) / prev) / 10 });
  }

  if (today.stock === 'in' || today.stock === 'out') {
    const known = before.findLast((r) => r.ok && (r.stock === 'in' || r.stock === 'out'));
    if (known && known.stock !== today.stock) alerts.push({ type: today.stock === 'out' ? 'out_of_stock' : 'back_in_stock' });
  }
  return alerts;
}
