import { and, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db';
import { listings, priceChecks, scrapeRuns } from '../db/schema';
import { todayInMontevideo } from './dates';
import type { PoliteClient } from './polite-client';
import { checkListing, isStoreId, safePageUrl, STORES, type StoreId } from './stores';
import type { CheckResult } from './types';

export type ScrapeSummary = {
  runId: number;
  checkedOn: string;
  ok: number;
  failed: number;
  skipped: number; // already ok today: not requested again
  active: number;
  byError: Record<string, number>;
};

/**
 * Saves one check. Re-runs on the same day are idempotent (one row per listing/day) and a failed
 * result never overwrites a successful one (e.g. a manual re-run at noon that gets a 429).
 */
export async function saveCheck(db: Db, listingId: number, checkedOn: string, checkedAt: string, r: CheckResult): Promise<void> {
  if (r.ok && (!Number.isInteger(r.priceCents) || r.priceCents <= 0)) {
    r = { ok: false, adapter: r.adapter, error: 'parse', detail: `invalid price ${r.priceCents}` };
  }
  const row = {
    listingId,
    checkedOn,
    checkedAt,
    ok: r.ok,
    adapter: r.adapter,
    priceCents: r.ok ? r.priceCents : null,
    currency: r.ok ? r.currency : null,
    stock: r.ok ? r.stock : null,
    error: r.ok ? null : r.error,
    detail: r.ok ? null : (r.detail ?? null)?.slice(0, 300) ?? null,
    name: r.ok ? (r.name?.trim().slice(0, 200) || null) : null,
    regularCents: r.ok && r.regularCents && r.regularCents > r.priceCents && r.regularCents < r.priceCents * 10 ? r.regularCents : null,
  };
  const { listingId: _l, checkedOn: _c, ...update } = row;
  await db
    .insert(priceChecks)
    .values(row)
    .onConflictDoUpdate({
      target: [priceChecks.listingId, priceChecks.checkedOn],
      set: update,
      setWhere: sql`${priceChecks.ok} = 0 or excluded.ok = 1`,
    });
}

function listingFilter(opts: { skipStores?: StoreId[]; onlyStores?: StoreId[]; productIds?: number[] }): SQL[] {
  const where: SQL[] = [eq(listings.active, true)];
  if (opts.skipStores?.length) where.push(notInArray(listings.store, opts.skipStores));
  if (opts.onlyStores) where.push(inArray(listings.store, opts.onlyStores));
  if (opts.productIds) where.push(inArray(listings.productId, opts.productIds.length ? opts.productIds : [-1]));
  return where;
}

/**
 * Checks every active listing that has no ok check today (a re-run only retries failures,
 * so stores aren't asked twice for the same price). Stores run in parallel (different hosts);
 * inside a store, one request at a time with the client's delay. A blocked store fails its
 * remaining listings as 'blocked' without contacting it again (the client remembers blocked hosts).
 * One listing's error (network, DB) never stops the others; the run row is always closed.
 */
export async function runScrape(opts: {
  db: Db;
  client: PoliteClient;
  now?: () => Date;
  trigger?: string;
  log?: (line: string) => void;
  /** Stores this runner must not contact (e.g. a store that refuses datacenter IPs). */
  skipStores?: StoreId[];
  /** Only these stores (the Vercel Cron run). */
  onlyStores?: StoreId[];
  /** Only these products (the admin's "check this product now"). */
  productIds?: number[];
}): Promise<ScrapeSummary> {
  const { db, client } = opts;
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const checkedOn = todayInMontevideo(now());

  const [run] = await db
    .insert(scrapeRuns)
    .values({ checkedOn, startedAt: now().toISOString(), trigger: opts.trigger ?? 'manual' })
    .returning({ id: scrapeRuns.id });

  const summary: ScrapeSummary = { runId: run.id, checkedOn, ok: 0, failed: 0, skipped: 0, active: 0, byError: {} };
  const fail = (error: string) => {
    summary.failed++;
    summary.byError[error] = (summary.byError[error] ?? 0) + 1;
  };
  try {
    const active = await db
      .select({ id: listings.id, store: listings.store, ref: listings.ref, pageUrl: listings.pageUrl, okToday: sql<number>`${priceChecks.id} is not null` })
      .from(listings)
      .leftJoin(priceChecks, and(eq(priceChecks.listingId, listings.id), eq(priceChecks.checkedOn, checkedOn), eq(priceChecks.ok, true)))
      .where(and(...listingFilter(opts)))
      .orderBy(listings.store, listings.id);
    summary.active = active.length;

    const byStore = new Map<string, typeof active>();
    for (const l of active) {
      if (l.okToday) summary.skipped++;
      else byStore.set(l.store, [...(byStore.get(l.store) ?? []), l]);
    }

    await Promise.allSettled(
      [...byStore].map(async ([store, items]) => {
        const known = isStoreId(store) ? STORES[store] : null;
        for (const l of items) {
          if (!known) {
            fail('parse');
            log(`unknown store "${store}" for listing #${l.id}`);
            continue;
          }
          let r: CheckResult;
          try {
            r = await checkListing(client, known.id, l.ref);
          } catch (e) {
            // A bug in one adapter must not stop the other stores.
            r = { ok: false, adapter: known.adapter, error: 'parse', detail: `unexpected: ${(e as Error).message}` };
          }
          try {
            await saveCheck(db, l.id, checkedOn, now().toISOString(), r);
            const page = r.ok && !l.pageUrl ? safePageUrl(known.id, r.url) : null;
            if (page) await db.update(listings).set({ pageUrl: page }).where(eq(listings.id, l.id));
          } catch (e) {
            fail('db');
            log(`${known.name.padEnd(12)} #${l.id} DB ERROR ${(e as Error).message}`);
            continue;
          }
          if (r.ok) summary.ok++;
          else fail(r.error);
          log(`${known.name.padEnd(12)} #${l.id} ${r.ok ? `${r.priceCents / 100} ${r.currency} ${r.stock}` : `ERROR ${r.error}${r.detail ? ` (${r.detail})` : ''}`}`);
        }
      }),
    );
  } finally {
    await db
      .update(scrapeRuns)
      .set({ finishedAt: now().toISOString(), okCount: summary.ok, failCount: summary.failed })
      .where(eq(scrapeRuns.id, run.id));
  }
  return summary;
}
