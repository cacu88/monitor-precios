// Store-wide promotions ("10 % con Itaú débito, lunes a miércoles, tope $ 500") and the day the
// owner plans to shop. Pure helpers first; the database ones at the end.
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { promos } from '../db/schema';
import { formatCents } from './money';
import { isStoreId, STORES, type StoreId } from './stores';

export type Promo = { id: number; store: string; percent: number; days: number[]; payment: string; capCents: number | null; until: string | null };

export const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first, as people say it

export class PromoError extends Error {}

/** "1,2,3" → [1, 2, 3]; anything else is dropped. */
export function parseDays(raw: string | null | undefined): number[] {
  const days = new Set(String(raw ?? '').split(',').filter((d) => /^\s*[0-6]\s*$/.test(d)).map((d) => Number(d.trim())).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  return WEEK.filter((d) => days.has(d));
}

/** [1, 2, 3] → "lun a mié"; [1, 3, 5] → "lun, mié y vie"; all seven → "todos los días". */
export function formatDays(days: number[]): string {
  const on = WEEK.filter((d) => days.includes(d));
  if (on.length === 7) return 'todos los días';
  const runs: number[][] = [];
  for (const d of on) {
    const last = runs.at(-1);
    if (last && WEEK.indexOf(d) === WEEK.indexOf(last.at(-1)!) + 1) last.push(d);
    else runs.push([d]);
  }
  const parts = runs.flatMap((r) => (r.length >= 3 ? [`${SHORT[r[0]]} a ${SHORT[r.at(-1)!]}`] : r.map((d) => SHORT[d])));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : (parts[0] ?? '');
}

/** Weekday of a YYYY-MM-DD day (0 = Sunday). */
export function weekday(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

/** The next date that is that weekday, today included; null weekday = today. */
export function shoppingDay(today: string, wanted: number | null): string {
  if (wanted == null) return today;
  const ahead = (wanted - weekday(today) + 7) % 7;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ahead);
  return d.toISOString().slice(0, 10);
}

/** Today and the six days after it, for "compro: …" (value = weekday; '' = today). */
export function dayOptions(today: string): { value: string; iso: string; label: string }[] {
  const fmt = new Intl.DateTimeFormat('es-UY', { weekday: 'long', day: 'numeric', timeZone: 'UTC' });
  return [0, 1, 2, 3, 4, 5, 6].map((n) => {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return { value: n === 0 ? '' : String(d.getUTCDay()), iso: d.toISOString().slice(0, 10), label: n === 0 ? `hoy, ${fmt.format(d)}` : fmt.format(d) };
  });
}

/** A shelf price with a percent off, as the cashier would charge it (before any cap). */
export function withPercent(cents: number, p: Promo | null): number {
  return p ? Math.round((cents * (100 - p.percent)) / 100) : cents;
}

export function appliesOn(p: Promo, day: string): boolean {
  return p.days.includes(weekday(day)) && (!p.until || day <= p.until);
}

/** The promos of a store that apply on that day. */
export function promosOn(all: Promo[], store: string, day: string): Promo[] {
  return all.filter((p) => p.store === store && appliesOn(p, day));
}

/**
 * The one that takes the most off this purchase (a capped 20 % can be worth less than 15 % with
 * no cap); on a tie the higher percent. Without an amount: the highest percent, then the higher cap.
 */
export function bestPromo(options: Promo[], subtotalCents?: number): Promo | null {
  const cap = (p: Promo) => p.capCents ?? Infinity;
  const off = (p: Promo) => (subtotalCents == null ? 0 : discountCents(subtotalCents, p));
  return [...options].sort((a, b) => off(b) - off(a) || b.percent - a.percent || cap(b) - cap(a))[0] ?? null;
}

/** What it takes off a purchase of that amount (rounded to the peso cent, never over the cap). */
export function discountCents(subtotalCents: number, p: Promo | null): number {
  if (!p || subtotalCents <= 0) return 0;
  return Math.min(Math.round((subtotalCents * p.percent) / 100), p.capCents ?? Infinity);
}

/** "−10 % con Itaú débito (lun a mié, tope $ 500)". */
export function promoText(p: Promo, withDays = true): string {
  const extra = [withDays && formatDays(p.days), p.capCents != null && `tope ${formatCents(p.capCents)}`].filter(Boolean).join(', ');
  return `−${p.percent} % con ${p.payment}${extra ? ` (${extra})` : ''}`;
}

/** Form → promo values; PromoError with a message the admin can act on. */
export function parsePromoForm(form: FormData, today: string): Omit<Promo, 'id'> {
  const store = String(form.get('store') ?? '');
  if (!isStoreId(store)) throw new PromoError('Elegí la tienda.');
  const percentRaw = String(form.get('percent') ?? '').trim();
  const percent = /^\d{1,2}$/.test(percentRaw) ? Number(percentRaw) : NaN;
  if (!Number.isInteger(percent) || percent < 1 || percent > 90) throw new PromoError('El descuento es un porcentaje entero entre 1 y 90.');
  const days = parseDays(form.getAll('day').map(String).join(','));
  if (!days.length) throw new PromoError('Marcá al menos un día.');
  const payment = String(form.get('payment') ?? '').trim().replace(/\s+/g, ' ');
  if (payment.length < 2 || payment.length > 40) throw new PromoError('Escribí con qué se paga (por ejemplo "Itaú débito").');
  // Pesos the Uruguayan way: "1500", "1.500" or "1.500,50". "10.50" is ambiguous, so it's refused.
  const capRaw = String(form.get('cap') ?? '').trim().replace(/^\$\s*/, '');
  if (capRaw && !/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(capRaw)) throw new PromoError('El tope es un monto en pesos, por ejemplo 500 o 1.500 (o dejalo vacío).');
  const cap = capRaw ? Number(capRaw.replace(/\./g, '').replace(',', '.')) : null;
  if (cap != null && !(cap > 0 && cap <= 1_000_000)) throw new PromoError('El tope es un monto en pesos, por ejemplo 500 o 1.500 (o dejalo vacío).');
  const until = String(form.get('until') ?? '').trim() || null;
  if (until && (!/^\d{4}-\d{2}-\d{2}$/.test(until) || new Date(`${until}T12:00:00Z`).toISOString().slice(0, 10) !== until)) throw new PromoError('La fecha de fin no es válida.');
  if (until && until < today) throw new PromoError('La fecha de fin ya pasó.');
  return { store, percent, days, payment, capCents: cap == null ? null : Math.round(cap * 100), until };
}

// --- Database ---

export async function listPromos(db: Db): Promise<Promo[]> {
  const rows = await db.select().from(promos).orderBy(asc(promos.store), asc(promos.id));
  return rows.map((r) => ({ id: r.id, store: r.store, percent: r.percent, days: parseDays(r.days), payment: r.payment, capCents: r.capCents, until: r.until }));
}

/** Promos still running on that day or later (ended ones stay out of every page). */
export async function currentPromos(db: Db, today: string): Promise<Promo[]> {
  return (await listPromos(db)).filter((p) => !p.until || p.until >= today);
}

export async function addPromo(db: Db, p: Omit<Promo, 'id'>): Promise<void> {
  await db.insert(promos).values({ ...p, days: p.days.join(',') });
}

export async function removePromo(db: Db, id: number): Promise<void> {
  await db.delete(promos).where(eq(promos.id, id));
}

export const storeLabel = (s: string) => (isStoreId(s) ? STORES[s as StoreId].name : s);
