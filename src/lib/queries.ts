import { and, asc, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { listings, priceChecks, products } from '../db/schema';
import { minusDays } from './dates';
import { SPARK_DAYS, summarizeProduct, type CheckRow, type ListingRow, type ProductSummary } from './dashboard';

const checkCols = {
  listingId: priceChecks.listingId,
  checkedOn: priceChecks.checkedOn,
  ok: priceChecks.ok,
  priceCents: priceChecks.priceCents,
  currency: priceChecks.currency,
  stock: priceChecks.stock,
  error: priceChecks.error,
  name: priceChecks.name,
  regularCents: priceChecks.regularCents,
};

async function checksSince(db: Db, listingIds: number[], since: string): Promise<CheckRow[]> {
  if (!listingIds.length) return [];
  return db
    .select(checkCols)
    .from(priceChecks)
    .where(and(inArray(priceChecks.listingId, listingIds), gte(priceChecks.checkedOn, since)))
    .orderBy(asc(priceChecks.checkedOn));
}

/** Every product with its summary. One query per table: the demo basket is tens of listings. */
export async function loadDashboard(db: Db, today: string, myStores: ReadonlySet<string> | null = null): Promise<ProductSummary[]> {
  const [ps, ls] = await Promise.all([db.select().from(products).orderBy(asc(products.name)), db.select().from(listings)]);
  const checks = await checksSince(
    db,
    ls.filter((l) => l.active).map((l) => l.id),
    minusDays(today, SPARK_DAYS - 1),
  );
  return ps.map((p) => summarizeProduct(p, ls as ListingRow[], checks, today, myStores));
}

export const HISTORY_DAYS = 60;

export async function loadProduct(db: Db, id: number, today: string, myStores: ReadonlySet<string> | null = null) {
  const [product] = await db.select().from(products).where(eq(products.id, id));
  if (!product) return null;
  const ls = (await db.select().from(listings).where(eq(listings.productId, id))) as ListingRow[];
  const checks = await checksSince(
    db,
    ls.map((l) => l.id),
    minusDays(today, HISTORY_DAYS - 1),
  );
  return { summary: summarizeProduct(product, ls, checks, today, myStores), listings: ls, checks };
}

/** Everything the history file needs: the last HISTORY_DAYS of one product, or of all of them (paused stores too). */
export async function loadHistory(db: Db, today: string, productId: number | null = null) {
  const [ps, ls] = await Promise.all([
    db.select().from(products).where(productId == null ? undefined : eq(products.id, productId)),
    db.select().from(listings).where(productId == null ? undefined : eq(listings.productId, productId)),
  ]);
  const checks = await checksSince(db, ls.map((l) => l.id), minusDays(today, HISTORY_DAYS - 1));
  return { products: ps, listings: ls as ListingRow[], checks };
}

/** The latest day with any check, for "prices of ..." in the header (a re-run that skipped everything doesn't hide it). */
export async function lastCheckDay(db: Db): Promise<{ day: string; ok: number; failed: number } | null> {
  const [row] = await db
    .select({ day: priceChecks.checkedOn, ok: sql<number>`sum(${priceChecks.ok})`, total: sql<number>`count(*)` })
    .from(priceChecks)
    .groupBy(priceChecks.checkedOn)
    .orderBy(desc(priceChecks.checkedOn))
    .limit(1);
  return row ? { day: row.day, ok: Number(row.ok), failed: Number(row.total) - Number(row.ok) } : null;
}

/** Admin list: every product with how many stores it has (paused ones included). */
export async function loadAdminList(db: Db) {
  return db
    .select({ id: products.id, name: products.name, myPriceCents: products.myPriceCents, currency: products.currency, stores: count(listings.id) })
    .from(products)
    .leftJoin(listings, eq(listings.productId, products.id))
    .groupBy(products.id)
    .orderBy(asc(products.name));
}
