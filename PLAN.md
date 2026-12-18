# monitor-precios — plan

Portfolio piece 5. Persona: owner of a small Uruguayan grocery / online "almacén" who wants
to know, every day, what the big supermarkets charge for the same products, without checking
sites by hand. **Pivoted 2026-12-16 from appliances to a supermarket basket** after stage 0
(see spike/FINDINGS.md): appliance stores price in USD and barely share models; supermarkets
price in UYU, share exact products and expose barcodes.

Stores (all server-side readable, robots OK): Disco, Devoto, Geant (same platform, JSON-LD
with gtin), El Dorado (VTEX public catalog API, ean), El Revoltijo (Salto; WooCommerce Store
API, no barcode). Out: Tata (client-side SPA), Tienda Inglesa (403), Felice (no site).
Reviewed 2026-12-16 by DeepSeek (…-1509-deepseek-monitor-precios-plan.md) and then
Gemini (…-1512-monitor-precios-plan.md), both in ~/Developer/gemini-revisiones/.
Single-tenant: the app IS the portfolio demo, every product is public on purpose
(no real client catalog in it; a client version would add per-product visibility).

## What it does
- The owner registers **products** (name, own price in UYU, **barcode** when known) and the
  app finds the same product in the barcode stores; for stores without barcode (El Revoltijo)
  the owner picks the match once from a name search. Each match = one listing (store + id/URL).
- Stock: `unknown` for Disco/Devoto/Geant (their JSON-LD says OutOfStock for everything,
  probably branch-dependent); real stock from El Dorado and El Revoltijo.
- Once a day a job visits each URL, extracts price + currency + stock, saves history.
- Dashboard: my price vs. cheapest competitor among listings **in my product's currency**
  ("no comparable" only if none matches; never cross-currency math), difference %,
  sparkline, last check status.
- Product detail: price history chart per store.
- Telegram alerts (rules, all unit-tested):
  - competitor below my price: only when it *crosses* below (yesterday's ok check was not).
  - drop ≥ X % vs. the last ok check (all UYU; keep the currency check anyway).
  - out of stock / back in stock: compare against the last *known* state (in/out),
    `unknown` is ignored ([in, unknown, in] → no alert).
  - failing N days in a row: only on the day the streak reaches exactly N (not every day after).
  - no alert when there is no previous ok check (first check, or first ok ever).
- Public demo: same dashboard read-only, real public prices of a few products.
  Admin (add/edit products) behind a password, like mis-gastos.

## Stack ("midudev-style", adapted to an M1 with 8 GB RAM)
Different from the other pieces (all Next.js) on purpose, to show range.
- **Astro** SSR (`@astrojs/vercel`): pages + API endpoints in one app, no Hono.
  Zero-JS pages; charts as server-side inline SVG; admin form = HTML + small vanilla script.
- **Bun**: package manager (`bun.lock` only), scripts (`bun run`), unit tests (`bun test`).
  App code stays Node-compatible (Vercel runs Node): no `Bun.*`/`bun:sqlite` in shared code.
  Node version pinned in `engines`. Playwright via `bunx playwright test` (1.65.1, cached Chromium).
- **TypeScript**, **Tailwind**, **Zod**, **Drizzle + @libsql/client** (remote URL in prod,
  `file:` locally), **cheerio**. Secrets read with `process.env` at runtime, never `import.meta.env`.
- Deploy: Vercel (gru1) for the web + Turso (sa-east-1).
- **Daily scraping runs in GitHub Actions**, not Vercel: `bun run scrape` on a schedule
  (09:00 UTC = 06:00 Montevideo) + `workflow_dispatch`; Turso URL/token + Telegram token in
  repo secrets. Reason: 30 sequential URLs with delays + 10 s timeouts can take minutes,
  beyond a Hobby function. Note: GitHub disables schedules after 60 days without repo
  activity → documented in README (re-enable by hand) + monthly keepalive if needed.
New deps get asked before installing.

## Extraction: one adapter per store
Chosen in stage 0 with evidence, hardcoded per domain:
- `gdu-jsonld` (Disco/Devoto/Geant product page JSON-LD; gtin is 14 digits with a leading 0 →
  normalize to GTIN-13). Discovery by barcode: the platform's sitemap (≈50k URLs, 7 MB) is
  read **only when matching a new product**, never in the daily run; cached.
- `woocommerce` (El Revoltijo Store API `/wp-json/wc/store/v1/products`; price already in
  minor units; search by name for matching, by id for the daily check).
- `vtex` (El Dorado public catalog API on its own www host; by ean `fq=alternateIds_Ean:`) — resolve the exact SKU of the URL (not `items[0]`), take
  the seller with stock; `AvailableQuantity 0` → stock out, price null; never accept
  `Price <= 0`. Verify its price matches the page (sales channel/region).
- `jsonld` (`schema.org/Product` → `offers.price`, `priceCurrency`, `availability`);
  `offers` may be an object, an array or an `AggregateOffer`; price may be a number or a
  string (strict `^\d+(\.\d{1,2})?$` → dot decimal; anything else → UY parser).
- `selector` (last resort, per-store CSS, must not catch "12 cuotas de $ …").
At most one fallback (jsonld → selector). No meta-tag layer.
Each adapter returns a normalized result: integer price in minor units (cents), required
currency (UYU/USD), stock = in/out/**unknown** (missing availability ≠ out of stock).
Sanity range check. The UY text parser (`$ 12.990`, `U$S 299`, `12.990,00`) is used by
`selector` and by `jsonld` for non-standard strings. Each check records adapter used and error kind.

## Politeness / blocking / legal
- robots.txt checked when adding a store **and on every run** (cached per run).
  Redirects followed by hand (`redirect: 'manual'`, max 5 hops), checking robots of each
  new host *before* requesting it. Crawl-delay respected up to 30 s; higher → skip domain.
- Sequential per domain, 2–3 s delay, 10 s timeout, honest generic User-Agent, ≤ ~30 URLs.
- 403/429/challenge page → `ok=false, error=blocked`, skip that domain for the rest of the
  run and record its remaining URLs as `blocked` too; never record it as "out of stock".
- Store only price/currency/stock/date (no images, descriptions, logos). Visible disclaimer
  ("public prices, for demonstration"); willing to anonymize a store if asked.

## Data
- products(id, name, my_price_cents, currency)
- listings(id, product_id, store, url, adapter, UNIQUE(product_id, url))
- price_checks(listing_id, checked_on [Montevideo date], price_cents, currency, stock,
  adapter, ok, error, UNIQUE(listing_id, checked_on)) — upsert, so re-runs are idempotent;
  an `ok=false` result **never overwrites** an `ok=true` row of the same day.
- alerts_sent(listing_id, alert_type, checked_on, UNIQUE(listing_id, alert_type, checked_on)).
Dates via `todayInMontevideo()`, never `toISOString()`.

## Security
- Admin: password login + lockout reused from mis-gastos, failed attempts **persisted in
  Turso** (not in memory); IP from `x-real-ip` (verify in Vercel docs); missing IP must not
  lock everybody out.
- "Preview extraction" (admin only): http/https only; resolve DNS and reject private,
  loopback, link-local, CGNAT (100.64/10), `fc00::/7`, `fe80::/10` and IPv4-mapped IPv6;
  manual redirects re-validated each hop; response size cap; timeout. Residual DNS-rebinding
  risk accepted (admin-only); pinning the IP only if it is cheap.
- One cron endpoint, `/api/cron/scrape` (El Revoltijo only): fails closed without `CRON_SECRET`,
  timing-safe compare.

## Stages
0. **Sources spike** — DONE 2026-12-16: 5 stores, 8-product seed basket
   (spike/basket/basket.json), trimmed fixtures (spike/fixtures/), AGENTS.md, .gitignore.
1. **Core without DB** — DONE 2026-12-16 (commit 11afcef, Gemini-reviewed): src/lib (money, gtin,
   dates, robots, url-guard, polite-client, adapters jsonld/vtex/woocommerce, stores, alerts),
   53 bun tests, typecheck = `tsc --noEmit` (astro check doesn't support TS 7), build OK.
   CLI `bun run check <store> <ref> …` verified live on all 5 stores. Astro 7.5, region via vercel.json.
   Note for stage 2: ~2.5 s/request per host → run hosts in parallel, sequential inside each host.
   First thing: smoke-test `@libsql/client` with `file:` under Bun and an Astro build for
   Vercel; if native bindings break, use `@libsql/client/web` (+ local sqld/Turso dev db).
2. **DB + daily run** — DONE 2026-12-16 (DeepSeek-reviewed; re-runs only retry listings without an ok check today): schema (+ scrape_runs; CHECK uses
   `is not null` because a NULL CHECK passes in SQLite), drizzle/0000_init.sql, `db:seed` loads
   the basket (35 listings; demo "my price" = chains' average rounded to $5), `bun run scrape`
   (stores in parallel, sequential per store; 35/35 ok in 21 s live), .github/workflows/scrape.yml
   (09:00 UTC, workflow_dispatch, concurrency group, fails fast without DATABASE_URL in CI).
3. **Alerts** — DONE 2026-12-16 (DeepSeek-reviewed): bot @precios_demo_facu_bot (token + chat id in
   .env.local, user-created). Outbox: alerts_sent keeps payload + sent_at (migration 0001); each run
   queues today's alerts and delivers every pending alert of the last 7 days, marking rows sent only
   after Telegram confirms the message that carried them (crash/Telegram down → retried next run,
   no duplicates). Digest packed by whole product blocks under 4000 chars; token redacted in errors;
   429 retry_after honored once. `bun run telegram:test`. Without TELEGRAM_* → dry run in the log.
4. **UI** — DONE 2026-12-17: `/` dashboard (my price vs cheapest fresh same-currency price,
   ties "y N más", 30-day sparkline, failing count; phone hides sparkline/status columns),
   `/producto/[id]` (server SVG chart from the first day with data, 14–60 days, store colors =
   dataviz palette slots 1–5, dashed "my price", hover titles, table view), `/admin` (login with
   ADMIN_PASSWORD + signed cookie SameSite=Strict + per-IP lockout in `login_failures`, migration
   0002; products CRUD; add listing by store link / barcode / El Revoltijo name search, with live
   preview via `/api/admin/preview` (JSON only, SSRF guard); pause/remove listings).
   The daily run now fills `listings.page_url` from VTEX `link` / Woo `permalink` (only https on
   the store's own origin). Public pages not CDN-cached (removed 2026-12-17: a 5-min cache + SWR showed deleted products for ~15 min after admin edits). 6 Playwright tests (desktop +
   phone).
5. **Ship**: landing, English README, LICENSE (all rights reserved), public GitHub repo,
   user creates Turso db + Vercel project + repo secrets, prod migrate, README live link.
   2026-12-17: landing ("Cómo funciona" + example Telegram alert built by buildMessages from
   src/lib/alert-sample.ts, shared with telegram:test), footer, og tags, README (EN), LICENSE DONE.
   LIVE 2026-12-17: https://monitor-precios-pearl.vercel.app · repo github.com/cacu88/monitor-precios.
   Turso db monitor-precios (sa-east-1) migrated + seeded; repo secrets set. El Revoltijo 403s
   datacenter IPs → CI SKIP_STORES=revoltijo, owner's Mac runs scripts/local-scrape.sh at 10:00 (launchd).

6. **Name search for every store** — 2026-12-17 (user couldn't add "Arroz Green Chef 1 kg" without a
   link/barcode): catalog table (migration 0003) filled weekly from Disco/Devoto/Geant sitemaps,
   El Dorado VTEX `ft` search, preview shows the barcode and fills the product's missing one.

Later/optional: CSV export, weekly summary, suggested price, WhatsApp alerts,
daily USD rate to compare across currencies.

## 2026-12-17 — One-step "new product"
/admin/nuevo: search once → stores fill in (preview per store, parallel) → size guard + duplicate warning →
create (product + listings all or nothing) → checkNow for that product. Reviewed as a plan with
segunda-opinion (Gemini): taken — verify each store live before ticking, El Dorado barcode→name fallback,
all-or-nothing save, prices never from the browser, warn (not block) on duplicates, cut camera/batch.
Not taken: "Vercel is blocked by El Revoltijo" (it answers Vercel; blocked is shown as addable anyway).

## 2026-12-17 — Shopper focus + shopping list
Pivot of the wording to shoppers (B2B use still works: same data). myPriceCents = target ("avisame si
baja de"); verdict: target reached / gap / savings vs priciest. "Mis tiendas" + list in cookies
(mis_tiendas, mi_lista: "id:qty,…"), saved by POST /preferencias (checkOrigin; fixed return pages).
/lista: per-store totals (missing items) + cheapest split + savings vs best complete store.
Telegram alerts still cover every store (owner-level, not per visitor). Next: price per kg/L (sizes.ts).

## 2026-12-17 — Price per kg / L / unit
unitPrice(cheapest, parseSize(product name)) in summaries; shown on dashboard, product page (per store)
and list. bestValue(): same name words + same unit kind, ≥2 presentations → cheapest per unit marked
(ties: no mark). Tata evaluated and rejected: client-rendered, sitemap 404, VTEX host robots Disallow all.

## 2026-12-17 — Product type (kind)
products.kind (migration 0004, nullable; null = guessKind(name) = first name word, accents kept). Set on
create when empty; editable in admin. bestOfKind(): same folded type + unit kind + currency, ≥2 with a unit
price → single cheapest marked ("✓ el más barato por kg de fideos (3)"); it takes precedence over the
presentation mark. Deploy order: prod:migrate BEFORE pushing (pages select the new column).

## 2026-12-17 — Store's own product name
price_checks.name (migration 0005) from Extracted.name on ok checks. listingStatus(productSize): storeSize,
sizeMismatch → not comparable (never cheapest; out of spark/list). Unit price uses the cheapest store's size.
Alert size_change vs the last ok check with a name (old rows null → no alert the first day).
Deploy order: prod:migrate BEFORE pushing.

## 2026-12-17 — Vercel Cron for El Revoltijo
Replaces the owner's launchd job (removed). 11:00 UTC (Hobby: fires anywhere in that hour), after the GitHub
run. runCron(): onlyStores, lock only against other cron runs (Vercel may deliver twice, never retries),
alerts queued and sent if TELEGRAM_* are set in Vercel. Nothing read → 502. No migration.

## 2026-12-17 — Telegram alerts only for the owner's stores
settings table (migration 0006, key/value): alert_stores, edited in /admin ("Avisos de Telegram"). Separate from
the visitors' "Mis tiendas" cookie (the daily job can't read cookies). Filtered when computing AND when sending
(pending ones of a store turned off later). '' / missing = every store; choosing none is refused.
Also silences "failing" alerts of the other stores. Deploy order: prod:migrate BEFORE pushing.

## 2026-12-17 — Owner's stores and list in the database
src/lib/prefs.ts: logged-in owner → settings rows my_stores / my_list (no migration); visitors → cookies as before.
First read with no row takes over that browser's cookie. Saves also write the cookie, so the list doesn't vanish
when the 7-day session ends; edits made logged out stay in that browser only (/lista says which case applies).

## 2026-12-17 — Home = the shopping list as a notebook
/ is the list (old /lista redirects there); the price table + "Cómo funciona" moved to /productos. Grouped by
basket.split; crossed-out items = prefs "done" (cookie mis_tachados / settings my_done, no migration). One tap =
POST /preferencias kind=item, op "tick:12" (applyItemOp in shopper.ts); the script in index.astro queues the
requests (each rewrites the whole list) and swaps in the server's HTML. Styles: .sheet* in global.css, heights in
multiples of --line. Font Patrick Hand (OFL) self-hosted in public/fonts.

## 2026-12-17 — Reset/load scripts, size parsing, un-crossing
prod:reset-products (backup in backups/, gitignored; typed confirmation; --restore into an empty db) and
prod:load-products <file> (empty db only; products + stores + owner's list, then reads prices). Sizes: three digits
after a separator are thousands in g/ml and decimals in kg/L; "90 GRS. X 3 UN." is a pack. The tick button needs
z-index: a crossed-out row is translucent (stacking context) and covered it.

## 2026-12-17 — Where to shop, and every store side by side
- List: each group reads "Comprar en <store>" with its subtotal, and a line under the title says which stores to go to.
- Productos: one column per store (all of them, not only mine), the lowest comparable price marked ✓; old prices, other sizes, out of stock and errors are labeled in the cell. "Mi tienda" marks the visitor's picks. The sparkline column went away (it is on each product's page).

## 2026-12-17 — Other brands to compare
- `prod:load-products <file> --append`: adds only products whose name isn't there yet, leaves the shopping list alone. `backups/otras-marcas.json` (not in git): 24 other brands for the owner's list (Los Sorchantes, Colonial, Coqueiro, Blue Patna, Noble, Palmolive…).
- Sizes: "170/120 GRS." is net/drained weight (a fraction only with a denominator ≤ 10), "90 GRS. 3 UN." and "Pack x3 … 90 g" are 270 g; "330 GRS. (PACK X 3)" stays 330 g.

## 2026-12-17 — Productos grouped by type
- The table is split by type (kindOf: the one set in the admin, else the guess). The guess keeps "X de Y" / "X al Y" ("Pulpa de tomate", "Galletitas al agua") and "Papel higiénico"; types group without case/accents.

## 2026-12-17 — Missing stores double-checked
- Gaps re-searched: Disco/Devoto/Geant via the sitemap catalog (~75k refs) and El Dorado by name. 4 were missed because El Dorado uses another barcode than Disco (Shiva, Coqueiro, Palmolive, Noble): `backups/tiendas-faltantes.json`.
- `load-products --append` also adds stores a product doesn't have yet (skips a ref another product uses).
- `storeSizeFor`: "90gr Pack X3" (per bar) vs "330 GRS. (PACK X 3)" (whole pack): the pack count is tried when the plain reading doesn't match the product's size.

## 2026-12-17 — Visual pass (UX/UI)
- Layout: sticky header with a logo (favicon.svg, no emoji), pill nav on desktop, a bottom tab bar on phones (thumb reach), skip link, one focus ring.
- Productos: search box (name/brand/size/type) and category chips, sticky on phones; one markup that is a table from md up and cards with store chips on phones (`.cmp` in global.css); lowest price as a green pill; badges as pills; unit prices from $ 100 in whole pesos.
- Product page: "Más barato hoy" summary, stores as a list sorted by price (unknown stock no longer shown), chart below.
- My stores: chips with checkboxes; list: shorter "Comprá en …" line, cards in the same style.

## 2026-12-17 — Optional type in load-products
- The JSON file may give `kind` per product (the type it is compared by); left out, the type is guessed from the name as before.

## 2026-12-17 — Kilos and litres compare
- `sameSize`: g against ml compares the amount (1 g ≈ 1 ml), so "Yogur 1 kg" and "Sachet 1Lt" are the same presentation; units (u) still never match a weight or volume.

## 2026-12-17 — prod:remove-listings
- `scripts/remove-listings.ts <file>` ([{ name, store }]): shows each store with its last check, asks for QUITAR, deletes the listings with their checks and alerts in one transaction. For stores that list a product but no longer sell it (page without a price).

## 2026-12-17 — Aisles over types
- `src/lib/categories.ts`: types map to aisles (Almacén, Lácteos, Fiambrería, Carnes, Panadería, Limpieza e higiene, Otros); cheese "(por kg)" is deli. Productos shows the aisle as a dark heading with its types under it; the chips are the aisles (with counts), and search also matches the aisle.

## 2026-12-17 — Promotions and the shopping day
- Table `promos` (migration 0007): store, percent 1–90, weekdays, payment ("Itaú débito"), optional cap per purchase, optional last day. Admin → "Promociones" adds/removes them.
- The list has "compro: hoy / viernes 18 / …" (cookie `dia_de_compra`; the owner's in settings `my_day`). Per item, the best percent of the day decides where it is cheapest; per store, the promo that takes the most off that subtotal (cap included) is applied. If a cap makes the split cost the same or more than one store with everything, everything goes to that store. The list only shows promos of the chosen day in my stores. Groups show "Pagá con … : −N %" and the amount; the total says how much is promo discount; "Si comprás todo en una sola tienda" shows totals after the promo.
- Deploy order: `bun run prod:migrate` BEFORE pushing (the pages read the new table).
- Productos: "Precios con promo para <día>" (same day preference as the list). Each cell with a promo that day shows "$ X con <pago>" and the green cheapest mark counts it (percent only; the cap is for the list total). Unit price and ★ stay on shelf prices.

## 2026-12-17 — Buscar ahorros
- `src/lib/swaps.ts`: for each list item, the product of the same type (kindOf) with the lowest price per kg / L / u in my stores, with the day's promo percent; only if it saves ≥ $ 5 and ≥ 3 % for the same amount. New quantity ≈ same amount (≥ 1 pack); `more` warns of a bigger pack.
- Home → "Buscar ahorros" (details, reopens via `/?ahorros=1#ahorros`): Cambiar (`swap:A:B:Q`), No me lo propongas (`skip:B`), Dejar el mío (`keep:A`), Volver a proponer todo (`reset:0`). keep/skip are prefs like the list (cookies no_cambiar/no_proponer; settings my_keep/my_skip for the owner). Products sold "(por kg)" have no size, so they are never proposed.
- "+ Anotar un producto" lists only products with a price read in my stores; a line says how many others my stores do not sell.
- `prod:remove-listings`: an entry without "store" removes the whole product (all stores, history; it drops out of the list).

## 2026-12-17 — Offers, weights, minced meat by quality
- Offers: `price_checks.regular_cents` (migration 0008). VTEX ListPrice > Price and Woo regular_price > price are saved as the usual price; Productos and the product page show "oferta · antes $ X". GDU pages show no previous price, so Disco/Devoto/Geant never show it.
- Weights: products named "(por kg)" go by weight in the list; qty counts 50 g steps (meat: 250 g steps from 1 kg; cold cuts/cheese: 100 g from 200 g); `lineCents` = per kg × kilos, used by the basket. Saved quantities snap to the grid (`normalizeQty`): below one step (old entries, "1" = one kilo) they start at the usual amount. Weighed products are never swapped.
- Minced meat: the 8 per-store products become 3 qualities (común, especial, magra) across stores: `backups/quitar-carne-picada.json` then `backups/carne-picada-calidades.json`.
- Deploy order: `prod:migrate` before pushing (queries read regular_cents).
