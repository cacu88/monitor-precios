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
- Ask the user before installing any dependency.
- Production: the user runs `prod:*` scripts and creates Turso/Vercel/GitHub secrets.
  Never push to main (= deploy) without an explicit OK. Never read `.env*` files.
- Before committing important changes, offer a segunda-opinion review.
