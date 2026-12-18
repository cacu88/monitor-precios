# monitor-precios — rules for agents

Read PLAN.md (what/why/stages) and spike/FINDINGS.md (store evidence) first.

- Stack: Astro SSR + Bun (local only) + TypeScript + Tailwind + Zod + Drizzle/libSQL + cheerio.
  App code must run on Node (Vercel): no `Bun.*` / `bun:sqlite` outside scripts and tests.
- Money: integers in minor units (cents), always with a currency. Never floats in the DB.
- Dates: Montevideo calendar date via a `todayInMontevideo()` helper, never `toISOString()`.
- Scraping politeness is a requirement, not an option: robots.txt every run, ≥ 2 s between
  requests per domain, 10 s timeout, generic UA `monitor-precios-demo/<version> (portfolio project)`,
  no personal data in requests. Blocked (403/429/challenge) ≠ out of stock.
- Tests never hit the network: use files in `fixtures/` (trimmed copies of real responses).
  `bun test` = unit tests in `tests/` (bunfig.toml root). `bun run test:e2e` = Playwright 1.65.1
  against `astro dev` on port 4410 with its own DB (`e2e/.tmp`, seeded by `e2e/seed.ts`) and a
  fake El Revoltijo (`E2E_FAKE_STORES=1`, ignored on Vercel). Locate the store select by role
  (`combobox`): its label text also matches "Producto en la tienda".
- Local dev: `bun run dev` (Bun loads `.env.local` into process.env; plain `astro dev` doesn't).
  Admin needs `ADMIN_PASSWORD` (12+ chars); without it /admin stays disabled.
- Server code reads secrets from `process.env` at request time, never `import.meta.env`.
- Name search: Disco group from the `catalog` table (weekly `.github/workflows/catalog.yml`,
  `bun run catalog`, sitemaps up to 15 MB via `get(..., { maxBytes })`); El Dorado via VTEX `ft`
  search; El Revoltijo via Woo Store API.
- El Revoltijo answers 403 to GitHub's IPs (not to Vercel's): CI runs with `SKIP_STORES=revoltijo` and a
  Vercel Cron (`vercel.json` → `GET /api/cron/scrape`, `src/lib/cron.ts`, Bearer `CRON_SECRET`)
  checks only that store, once a day, same honest UA. If it starts answering 403 there too, remove
  it from the cron: never work around a block (proxies, fake UA). Manual fallback from a home
  connection: `scripts/local-scrape.sh` (`prod:scrape`; launchd via `local:install`).
- Ask the user before installing any dependency.
- Production: the user runs `prod:*` scripts and creates Turso/Vercel/GitHub secrets.
  Never push to main (= deploy) without an explicit OK. Never read `.env*` files.
- Before committing functional changes, offer an isolated Codex review (criteria and steps: `~/Developer/agentes-gratis/README.md`).
