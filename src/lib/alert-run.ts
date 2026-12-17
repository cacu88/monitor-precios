import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db';
import { alertsSent, listings, priceChecks, products } from '../db/schema';
import { evaluateAlerts, type Alert, type AlertConfig, type CheckRow } from './alerts';
import { formatCents } from './money';
import { escapeHtml, MAX_MESSAGE } from './telegram';
import { getAlertStores } from './settings';
import { isStoreId, STORES } from './stores';
import type { Currency } from './types';
import { minusDays } from './dates';

export { minusDays };

export const ALERT_DEFAULTS = { dropPct: 10, failingDays: 3, historyDays: 60, resendDays: 7 };

export type PendingAlert = Alert & {
  listingId: number;
  productId: number;
  productName: string;
  store: string;
  myPriceCents: number | null;
  myCurrency: Currency;
};

export type QueuedAlert = PendingAlert & { id: number; checkedOn: string };

/** Alerts for listings checked on `checkedOn`, only in the owner's alert stores (pure rules in alerts.ts applied to each history). */
export async function computeAlerts(db: Db, checkedOn: string, cfg = ALERT_DEFAULTS): Promise<PendingAlert[]> {
  const stores = await getAlertStores(db);
  const rows = await db
    .select({
      listingId: listings.id,
      store: listings.store,
      productId: products.id,
      productName: products.name,
      myPriceCents: products.myPriceCents,
      myCurrency: products.currency,
      checkedOn: priceChecks.checkedOn,
      ok: priceChecks.ok,
      priceCents: priceChecks.priceCents,
      currency: priceChecks.currency,
      stock: priceChecks.stock,
      name: priceChecks.name,
    })
    .from(priceChecks)
    .innerJoin(listings, eq(listings.id, priceChecks.listingId))
    .innerJoin(products, eq(products.id, listings.productId))
    .where(and(eq(listings.active, true), gte(priceChecks.checkedOn, minusDays(checkedOn, cfg.historyDays)), stores ? inArray(listings.store, [...stores]) : undefined))
    .orderBy(asc(priceChecks.listingId), asc(priceChecks.checkedOn));

  const byListing = new Map<number, typeof rows>();
  for (const r of rows) byListing.set(r.listingId, [...(byListing.get(r.listingId) ?? []), r]);

  const pending: PendingAlert[] = [];
  for (const [listingId, history] of byListing) {
    const last = history.at(-1)!;
    if (last.checkedOn !== checkedOn) continue; // not checked today: nothing new to say
    const config: AlertConfig = { myPriceCents: last.myPriceCents, myCurrency: last.myCurrency, dropPct: cfg.dropPct, failingDays: cfg.failingDays };
    const checks: CheckRow[] = history.map((h) => ({ checkedOn: h.checkedOn, ok: h.ok, priceCents: h.priceCents, currency: h.currency, stock: h.stock, name: h.name }));
    for (const a of evaluateAlerts(checks, config)) {
      pending.push({ ...a, listingId, productId: last.productId, productName: last.productName, store: last.store, myPriceCents: last.myPriceCents, myCurrency: last.myCurrency });
    }
  }
  return pending;
}

/** Puts today's alerts in the outbox (UNIQUE listing/type/day → a second run adds nothing). */
export async function queueAlerts(db: Db, checkedOn: string, alerts: PendingAlert[]): Promise<number> {
  if (!alerts.length) return 0;
  const inserted = await db
    .insert(alertsSent)
    .values(alerts.map((a) => ({ listingId: a.listingId, alertType: a.type, checkedOn, payload: JSON.stringify(a) })))
    .onConflictDoNothing()
    .returning({ id: alertsSent.id });
  return inserted.length;
}

/**
 * Unsent alerts of the last `resendDays` days (older ones are stale: never sent), except those of
 * stores the owner turned off after they were queued.
 */
export async function pendingAlerts(db: Db, today: string, resendDays = ALERT_DEFAULTS.resendDays): Promise<QueuedAlert[]> {
  const rows = await db
    .select()
    .from(alertsSent)
    .where(and(isNull(alertsSent.sentAt), gte(alertsSent.checkedOn, minusDays(today, resendDays))))
    .orderBy(asc(alertsSent.checkedOn), asc(alertsSent.id));
  const stores = await getAlertStores(db);
  return rows
    .map((r) => ({ ...(JSON.parse(r.payload) as PendingAlert), id: r.id, checkedOn: r.checkedOn }))
    .filter((a) => !stores || (isStoreId(a.store) && stores.has(a.store)));
}

const dmy = (day: string) => day.split('-').reverse().join('/');
const money = (cents: number | undefined, currency: Currency | undefined, fallback: Currency) =>
  cents != null ? formatCents(cents, currency ?? fallback) : '';

function line(a: QueuedAlert, today: string): string {
  const s = escapeHtml(isStoreId(a.store) ? STORES[a.store].name : a.store);
  const price = money(a.priceCents, a.currency, a.myCurrency);
  const prev = money(a.previousCents, a.previousCurrency, a.myCurrency);
  const late = a.checkedOn !== today ? ` <i>(del ${dmy(a.checkedOn)})</i>` : '';
  switch (a.type) {
    case 'below_my_price':
      return `🎯 <b>${s}</b> llegó a tu precio objetivo: ${price} (antes ${prev})${late}`;
    case 'price_drop':
      return `📉 <b>${s}</b> bajó ${String(a.dropPct).replace('.', ',')} %: ${prev} → ${price}${late}`;
    case 'out_of_stock':
      return `⛔ <b>${s}</b> se quedó sin stock${late}`;
    case 'back_in_stock':
      return `✅ <b>${s}</b> volvió a tener stock${late}`;
    case 'size_change': {
      const pct = a.unitChangePct;
      const per = pct == null || pct === 0 ? '' : `: ${pct > 0 ? 'sube' : 'baja'} ${String(Math.abs(pct)).replace('.', ',')} % por ${a.newSize?.match(/(kg|g)$/) ? 'kg' : a.newSize?.match(/(L|ml)$/) ? 'L' : 'unidad'}`;
      return `📦 <b>${s}</b> cambió el tamaño: ${escapeHtml(a.previousSize ?? '?')} → ${escapeHtml(a.newSize ?? '?')}${per}${late}`;
    }
    case 'failing':
      return `⚠️ <b>${s}</b>: no pudimos leer el precio hace ${a.days} días${late}`;
  }
}

export type OutgoingMessage = { text: string; ids: number[] };

/**
 * Digest grouped by product (Spanish: the owner reads it), packed into messages under
 * Telegram's limit without ever cutting a product block (so no HTML tag is split).
 * Each message knows which outbox rows it carries.
 */
export function buildMessages(today: string, alerts: QueuedAlert[]): OutgoingMessage[] {
  const header = `🛒 <b>Monitor de precios</b> · ${dmy(today)}`;
  const byProduct = new Map<number, QueuedAlert[]>();
  for (const a of alerts) byProduct.set(a.productId, [...(byProduct.get(a.productId) ?? []), a]);
  const messages: OutgoingMessage[] = [];
  let current: OutgoingMessage = { text: header, ids: [] };
  for (const list of byProduct.values()) {
    const p = list[0];
    const mine = p.myPriceCents != null ? ` · objetivo ${formatCents(p.myPriceCents, p.myCurrency)}` : '';
    const name = escapeHtml(p.productName.slice(0, 120));
    const block = `<b>${name}</b>${mine}\n${list.map((a) => line(a, today)).join('\n')}`.slice(0, MAX_MESSAGE - header.length - 2);
    if (current.ids.length && current.text.length + 2 + block.length > MAX_MESSAGE) {
      messages.push(current);
      current = { text: header, ids: [] };
    }
    current.text += `\n\n${block}`;
    current.ids.push(...list.map((a) => a.id));
  }
  if (current.ids.length) messages.push(current);
  return messages;
}

/**
 * Sends pending alerts message by message; each message's rows are marked sent only after
 * Telegram confirms it. Stops at the first failure: the rest stays pending for the next run.
 */
export async function deliverAlerts(
  db: Db,
  today: string,
  send: (text: string) => Promise<void>,
  now: () => Date = () => new Date(),
): Promise<{ sent: number; pending: number }> {
  const queued = await pendingAlerts(db, today);
  let sent = 0;
  for (const m of buildMessages(today, queued)) {
    await send(m.text); // throws → caller reports; these rows stay pending
    await db.update(alertsSent).set({ sentAt: now().toISOString() }).where(inArray(alertsSent.id, m.ids));
    sent += m.ids.length;
  }
  return { sent, pending: queued.length - sent };
}
