# Supermarket Price Monitor (Uruguay)

**Competitor price tracking for retailers:** daily scraping, price history, Telegram alerts and
CSV exports for Excel, Google Sheets or n8n. Built for a small shop that sells the same products as
the big supermarkets. Every morning it reads the public price and stock of each product in five Uruguayan stores,
shows **my price vs. the cheapest one** on a dashboard and sends a **Telegram alert** when a
competitor goes below my price, a price drops 10 % or more, stock changes or a store stops answering.

**Live demo:** [monitor-precios-pearl.vercel.app](https://monitor-precios-pearl.vercel.app) — a basket of real supermarket products in Disco, Devoto, Geant,
El Dorado and El Revoltijo (Salto). "My price", where set, is made up. Admin is behind a password.
(The app speaks Spanish and uses Uruguayan pesos, as it was built for the Uruguayan market.)

## What it does

- **CSV export**: today's comparison (my price, lowest, average, highest, difference, one column per
  store) and 60 days of history, for all products or one. `/exportar/comparacion.csv` and
  `/exportar/historial.csv` open directly in Excel with Uruguayan settings; `?formato=intl` gives
  comma-separated values with decimal dots for Sheets, n8n or scripts. Text read from the stores is
  escaped so a spreadsheet never runs it as a formula.
- **Import my prices** (admin): upload a CSV (name, barcode, price) or the downloaded comparison
  with "Mi precio" filled in. The changes are shown before anything is saved; products not followed
  yet are created only if asked, and empty cells never erase a price.
- **Dashboard**: per product, my price, the cheapest competitor (only prices from the last 3 days,
  only in the same currency: never pesos against dollars), the difference, a 30-day sparkline and
  stores that failed today. Ties show "and N more".
- **Product page**: a price-history chart per store with "my price" as a dashed line, drawn as
  server-side SVG (no chart library, no client JS), plus the same data as a table.
- **Alerts on Telegram**, all rule-based and unit-tested: a competitor *crosses* below my price;
  a drop of 10 % or more vs. the last good reading; out of / back in stock (unknown stock is
  ignored); a store failing 3 days in a row (once, not every day). Alerts go through an
  **outbox**: an alert is marked sent only after Telegram confirms the message that carried it,
  so a crash or a Telegram outage delays alerts instead of losing or duplicating them.
  The owner picks in the admin which stores raise alerts; prices are still tracked in all of them.
- **The home page is the shopping list**, drawn as a notebook page (CSS only): items grouped by the
  store where each is cheapest today, crossed out as they go in the cart, total at the bottom. Plain
  forms that work without JavaScript; a small script only saves the reload. The price table is in `/productos`.
- **For shoppers**: "where is it cheapest today?" Each visitor picks **my stores** (where they can
  actually buy) and builds a **shopping list** with quantities; both live in cookies, no accounts (the
  logged-in owner's are in the database, the same on every device).
  The list shows the total in each store (and what each one is missing) and the total buying each
  item where it's cheapest, with the savings. A product's own price works as a **target**: the
  dashboard says how far it is, and Telegram alerts when a store reaches it.
- **Price per kg / L / unit** from the size in the name (1/2 kg, 1.000 cc, packs), next to every
  price; when two presentations of the same product are tracked (1 kg and 5 kg), the one that is
  cheaper per kg is marked. Each product also has a **type** ("Fideos", "Arroz"; the first word of the name
  unless set in the admin), and the cheapest per kg/L of each type, any brand, is marked too.
- **Each store's own product name** is saved with every check (no extra request: it's in the
  response). A store selling another presentation (500 g for a 1 kg product) is flagged and never
  counted as the cheapest; price per kg uses each store's real size; and a **size change** alert
  catches shrinkflation ("📦 1 kg → 900 g: sube 11,1 % por kg"), which the price alone can't show.
- **Admin, one-step "new product"**: search once, pick the product, and the five stores fill in
  with a **live preview** each (in parallel from the browser): the same Disco/Devoto/Geant product,
  El Dorado by barcode (or by name when that finds nothing), El Revoltijo's closest match. Name and
  barcode come from the store. **Size guard** (1 kg = 1000 g, 1 L = 1000 cc, packs) leaves a store
  with another size unticked, and a **duplicate warning** links an existing product with the same
  barcode or a similar name. Product and stores are saved together (all or nothing), then their
  prices are checked on the server: nothing price-related is taken from the browser.
- **Admin, per product**: add a store by name search, link or barcode with a live preview; pause
  or remove stores; edit or delete products; "check now" buttons.
- **Check now** buttons in the admin (all products, or one): the same polite daily run, from the
  server, only for listings without today's price; a lock stops double runs, and alerts found this
  way are queued for the next scheduled run.
- **Name search everywhere**: El Revoltijo and El Dorado through their public search APIs (El
  Dorado's returns barcodes). Disco, Devoto and Geant have no server-side search, so a weekly job
  copies their **public sitemaps** (~75k product URLs; the URL slug is the product name, and the
  three chains share it) into the database, and the admin searches that copy without contacting
  the stores.

## Scraping, politely

- One adapter per store platform, all reading **structured data**, not page layout:
  JSON-LD `Product` (Disco/Devoto/Geant), the VTEX public catalog API by barcode (El Dorado), the
  WooCommerce Store API by product id (El Revoltijo). Evidence for each store, and the stores left
  out and why, is in [`spike/FINDINGS.md`](spike/FINDINGS.md).
- **robots.txt** is fetched and honored for every origin and every redirect hop (own parser,
  RFC 9309 rules, Crawl-delay), at least 2 s between requests to the same store, 10 s timeout,
  3 MB body cap, an honest User-Agent, no cookies or personal data.
- **Blocked is not out of stock**: a 403/429 or a challenge page marks the store as blocked for
  the run and is shown as an error, never as a price or stock change.
- Money is stored as **integer cents with a currency**; ambiguous strings like `12.990` are
  rejected instead of guessed. Dates are **Montevideo calendar days**.
- The admin preview fetches from the server, so it has an **SSRF guard** on every hop
  (http/https only, public IPs only, IPv4-mapped/NAT64 IPv6 unwrapped, standard ports).

## How it's built

- **Astro** (SSR) on **Vercel**, **Tailwind**, **Zod**, **Drizzle + Turso (libSQL)** with versioned
  migrations, **cheerio**. **Bun** as package manager, script runner and unit-test runner.
- The daily job runs in **GitHub Actions** (cron); a small **Vercel Cron** covers the one store that
  refuses GitHub's IPs (bearer secret, closed if the secret is missing). Stores run in
  parallel, requests inside a store one at a time; re-runs only retry what failed today, and a
  failed re-run never overwrites a good price of the same day.
- **Admin login**: one password, HMAC-signed expiring cookie (HttpOnly, SameSite=Strict),
  constant-time compare, per-IP lockout stored in the database (IP hashed). Forms are protected
  by Astro's origin check; the preview endpoint only accepts JSON.
- Pages are rendered on every request (no CDN cache), so admin changes show up at once; admin pages are `no-store`.

| File | Role |
| --- | --- |
| `src/lib/adapters/` | JSON-LD, VTEX and WooCommerce parsers |
| `src/lib/polite-client.ts` / `robots.ts` / `url-guard.ts` | HTTP client with robots.txt, delays, blocking detection and SSRF guard |
| `src/lib/stores.ts` | The five stores and how each one identifies a product |
| `src/lib/scrape.ts` / `scripts/scrape.ts` | Daily run (GitHub Actions) |
| `src/lib/cron.ts` / `src/pages/api/cron/scrape.ts` | Daily run for El Revoltijo (Vercel Cron) |
| `src/lib/alerts.ts` / `alert-run.ts` / `telegram.ts` | Alert rules, outbox and Telegram digest |
| `src/lib/dashboard.ts` / `chart.ts` / `queries.ts` | Dashboard numbers and SVG chart geometry |
| `src/lib/admin.ts` / `auth.ts` | Admin input parsing, preview/search, login |
| `src/lib/catalog.ts` / `scripts/catalog.ts` | Weekly sitemap copy for name search (Disco group) |
| `src/pages/` | Dashboard, product page, admin, preview endpoint |

## Run it locally

1. Install [Bun](https://bun.sh), then `bun install`.
2. `bun run db:migrate` (creates `local.db`), `bun run db:seed` (the 8-product basket),
   `bun run scrape` (one real pass over the stores, about 20 s), optionally `bun run catalog`
  (the Disco/Devoto/Geant product list for name search, about 10 s).
3. Optional `.env.local`: `ADMIN_PASSWORD=` (12+ characters; without it the admin stays off),
   `TELEGRAM_BOT_TOKEN=` and `TELEGRAM_CHAT_ID=` (without them alerts are printed, not sent).
4. `bun run dev` and open http://localhost:4321.

`bun run check <store> <ref>` reads one product live, e.g. `bun run check eldorado 7730241003654`.

**Tests**: `bun test` (unit and database tests; they never touch the network, real responses are
trimmed into `fixtures/`) and `bun run test:e2e` (Playwright on a desktop and a phone browser, with
its own throwaway database and a fake store).

## Deploy

- Create a Turso database and a Vercel project; set `DATABASE_URL`, `DATABASE_AUTH_TOKEN` and
  `ADMIN_PASSWORD` in Vercel. Keep a local copy in `.env.production.local` (never committed) and run
  `bun run prod:migrate` before deploying code that needs new tables (`bun run prod:seed` loads
  the demo basket once).
- For the Vercel Cron, also set `CRON_SECRET` (16+ random letters and numbers) in Vercel; without it
  the endpoint answers 401 to everybody. `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are optional
  there: without them its alerts go out with the next GitHub run. Redeploy after changing variables.
- **Failure notices** (need `TELEGRAM_*`): the GitHub job sends one if it fails or is cancelled
  (it fails when no price at all could be read); the Vercel Cron when it reads nothing or crashes.
  A run that never starts is not detected.
- GitHub repository secrets for the daily job: `DATABASE_URL`, `DATABASE_AUTH_TOKEN`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. GitHub pauses scheduled workflows after 60 days
  of repository inactivity. The first
  run can be started by hand from the Actions tab (`workflow_dispatch`).

## Limits

- Disco, Devoto and Geant don't publish stock on the product page (it depends on the branch), so
  their stock shows as unknown.
- The same barcode isn't always the same product across chains, so matches are confirmed by
  the owner in the preview instead of trusted blindly.
- El Revoltijo answers 403 to GitHub's IPs, so GitHub Actions skips it (`SKIP_STORES`) instead of
  insisting. It does answer Vercel, so a Vercel Cron checks it once a day (between 08:00 and 08:59
  in Montevideo; Vercel doesn't retry a failed run). That run only checks what has no price yet
  today, and its alerts go through the same outbox. `scripts/local-scrape.sh` is the manual fallback.
- Tata and Tienda Inglesa are not included: one renders prices only in the browser, the other
  refuses automated requests.

## License

All rights reserved: see [LICENSE](LICENSE). Published for portfolio and evaluation purposes.
