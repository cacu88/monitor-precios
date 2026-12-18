import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const createdAt = () => text('created_at').notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%SZ','now'))`);

/** The owner's own products (single tenant: this app is the portfolio demo, all public). */
export const products = sqliteTable(
  'products',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    ean: text('ean'), // GTIN-13 when known (matching helper, not identity)
    myPriceCents: integer('my_price_cents'), // null = owner doesn't sell it, just watches
    currency: text('currency', { enum: ['UYU', 'USD'] }).notNull().default('UYU'),
    kind: text('kind'), // "Fideos", "Arroz": to compare across brands per kg/L; null = first word of the name
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('products_ean_uq').on(t.ean),
    check('products_price_ck', sql`${t.myPriceCents} is null or (typeof(${t.myPriceCents}) = 'integer' and ${t.myPriceCents} > 0)`),
  ],
);

/** One product at one store. ref = how that store identifies it (see src/lib/stores.ts). */
export const listings = sqliteTable(
  'listings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    store: text('store', { enum: ['disco', 'devoto', 'geant', 'eldorado', 'revoltijo'] }).notNull(),
    ref: text('ref').notNull(),
    pageUrl: text('page_url'), // public page for people (Woo permalink, VTEX link)
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('listings_product_store_uq').on(t.productId, t.store),
    uniqueIndex('listings_store_ref_uq').on(t.store, t.ref),
    check('listings_store_ck', sql`${t.store} in ('disco', 'devoto', 'geant', 'eldorado', 'revoltijo')`),
  ],
);

/** One row per listing per Montevideo day. An ok row is never overwritten by a failed one. */
export const priceChecks = sqliteTable(
  'price_checks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    listingId: integer('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
    checkedOn: text('checked_on').notNull(), // YYYY-MM-DD, America/Montevideo
    checkedAt: text('checked_at').notNull(), // ISO instant of the request
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    priceCents: integer('price_cents'),
    currency: text('currency', { enum: ['UYU', 'USD'] }),
    stock: text('stock', { enum: ['in', 'out', 'unknown'] }),
    adapter: text('adapter').notNull(),
    error: text('error'),
    detail: text('detail'),
    name: text('name'), // the product's name as the store shows it (ok rows): its real size, and size changes
    regularCents: integer('regular_cents'), // the price before an offer, when the store shows one above price_cents
  },
  (t) => [
    uniqueIndex('price_checks_listing_day_uq').on(t.listingId, t.checkedOn),
    index('price_checks_day_idx').on(t.checkedOn),
    // "is not null" matters: in SQLite a CHECK that evaluates to NULL passes.
    check(
      'price_checks_ok_ck',
      sql`(${t.ok} = 1 and typeof(${t.priceCents}) = 'integer' and ${t.priceCents} > 0 and ${t.currency} is not null) or (${t.ok} = 0 and ${t.error} is not null)`,
    ),
  ],
);

/**
 * Outbox + dedupe: one alert of a type per listing per day, even if the job runs twice.
 * sent_at stays null until Telegram confirms the message that carried it; pending alerts of the
 * last days are re-sent by the next run (a crash or a Telegram error never loses them).
 */
export const alertsSent = sqliteTable(
  'alerts_sent',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    listingId: integer('listing_id').notNull().references(() => listings.id, { onDelete: 'cascade' }),
    alertType: text('alert_type').notNull(),
    checkedOn: text('checked_on').notNull(),
    payload: text('payload').notNull().default('{}'), // JSON of the alert, to re-send it later as it was
    sentAt: text('sent_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('alerts_sent_uq').on(t.listingId, t.alertType, t.checkedOn), index('alerts_sent_pending_idx').on(t.sentAt, t.checkedOn)],
);

/** One row per job run (dashboard shows "last update"; failures are visible). */
export const scrapeRuns = sqliteTable('scrape_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  checkedOn: text('checked_on').notNull(),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  okCount: integer('ok_count').notNull().default(0),
  failCount: integer('fail_count').notNull().default(0),
  trigger: text('trigger').notNull().default('manual'), // schedule | manual | workflow_dispatch | local | admin | vercel-cron
});

/** Owner-level settings, e.g. alert_stores = "revoltijo,eldorado" ('' = every store). See src/lib/settings.ts. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** Admin login attempts per hashed IP (in the DB so the lockout works across Vercel instances). */
export const loginFailures = sqliteTable(
  'login_failures',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: integer('at').notNull(), // epoch ms
    ipHash: text('ip_hash').notNull(),
  },
  (t) => [index('login_failures_ip_idx').on(t.ipHash, t.at)],
);

/**
 * Product names of the Disco group (Disco/Devoto/Geant share "<slug>/<id>"), from their public
 * sitemaps, refreshed weekly (scripts/catalog.ts). Only used to search by name in the admin:
 * the slug is the name. `compact` = slug without separators, so "1kg" matches "1-kg".
 */
export const catalog = sqliteTable(
  'catalog',
  {
    ref: text('ref').primaryKey(), // "<slug>/<id>"
    compact: text('compact').notNull(),
    inDisco: integer('in_disco', { mode: 'boolean' }).notNull().default(false),
    inDevoto: integer('in_devoto', { mode: 'boolean' }).notNull().default(false),
    inGeant: integer('in_geant', { mode: 'boolean' }).notNull().default(false),
    seenOn: text('seen_on').notNull(), // last refresh that listed it
  },
);

/** Store-wide discounts the owner can use ("10 % con Itaú débito, lunes a miércoles"). */
export const promos = sqliteTable(
  'promos',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    store: text('store').notNull(),
    percent: integer('percent').notNull(), // 1–90
    days: text('days').notNull(), // weekdays it applies, "1,2,3" (0 = Sunday)
    payment: text('payment').notNull(), // how to pay: "Itaú débito"
    capCents: integer('cap_cents'), // most it takes off one purchase; null = no cap
    until: text('until'), // last day, YYYY-MM-DD; null = until removed
    createdAt: createdAt(),
  },
  (t) => [check('promos_percent_ck', sql`${t.percent} between 1 and 90`), index('promos_store_idx').on(t.store)],
);
