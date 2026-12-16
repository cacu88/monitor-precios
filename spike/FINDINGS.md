# Stage 0 — sources spike findings (2026-12-16)

Probe: `spike/probe.sh` (robots.txt + home, 2 s apart, UA "monitor-precios-demo/0.1 (portfolio project)").
Raw responses in `spike/out/` (gitignore later; do not use as test fixtures without trimming).

| Store | Reachable | Platform | Product page data | Currency | Verdict |
|---|---|---|---|---|---|
| geant.com.uy | yes | custom (`/product/<slug>/<id>`) | JSON-LD Product: price 4442.55, priceCurrency UYU, availability | UYU | usable (`jsonld`); search is client-side |
| divino.com.uy | yes | custom (`/catalogo/<slug>_<id>_001`) | microdata `itemprop` price 120, priceCurrency USD, availability | USD | usable (`microdata`); category pages server-rendered |
| banifox.com | yes | nopCommerce | microdata price 1270.00 USD, InStock | USD | usable (`microdata`); mostly computers, few TVs/appliances |
| tata.com.uy (+ multiahorro → tata) | yes | VTEX FastStore | product/category pages rendered client-side; `/api/catalog_system` on www → 404 | — | out (would need the internal vtexcommercestable host: not used on purpose) |
| tiendainglesa.com.uy | robots 200, pages 403 | — | blocked | — | out |
| thot.com.uy | yes | WordPress | software company, not a shop | — | out |
| motociclo / laganga / pcmedic .com.uy | no response (with and without www) | — | — | — | out (domain names probably wrong) |

robots.txt: none of the usable stores disallow product or category pages.

## Takeaways
- Adapters needed: `jsonld` + **`microdata`** (itemprop price/priceCurrency/availability) — add
  microdata to the plan; `vtex` not needed for now.
- Currency split: appliance/electronics specialty stores price in **USD** (Divino, Banifox),
  supermarkets in **UYU** (Geant). Comparable products must come from same-currency stores.
- Catalog overlap is the real problem: Divino (appliances, TVs) and Banifox (computers) barely overlap;
  Geant's search is client-side, so finding matches there is manual.
- Open: need 1–2 more USD electronics/appliance stores with server-rendered product pages,
  or a different category with better overlap.

## Supermarkets round (2026-12-16)

| Store | Platform | Data | Notes |
|---|---|---|---|
| disco.com.uy, devoto.com.uy, geant.com.uy | same group platform (`/product/<slug>/<id>`, same ids in all three) | JSON-LD Product with **gtin** (14 digits, leading 0), price, UYU, availability | sitemap index → sitemap-1/2.xml (~50k product URLs, 7 MB) for discovery. `availability` was OutOfStock for every product tested → probably depends on the selected branch: treat as `unknown` for this platform. robots: only cart/checkout/account/login disallowed. |
| eldorado.com.uy | VTEX classic | `/api/catalog_system/pub/products/search` on www works (HTTP 206), `items[].ean` (13 digits), `commertialOffer.Price` decimal pesos, `AvailableQuantity` | lookup by barcode: `fq=alternateIds_Ean:<ean13>`. robots disallows `/busca/*` (not `/api`). |
| macromercado.com.uy | WordPress, institutional | no online prices | out |

Price differences are real: rice 500 g → Geant $46 vs Disco/Devoto $48; rice 5 kg → $309 in Disco, Geant and El Dorado.
Matching: GTIN-13 = gtin with the leading 0 removed (07730114000575 ↔ 7730114000575). Verified on one product.
Salto (city): web search found no local supermarket with an online shop.

Adapters needed: `jsonld` (group platform) + `vtex` (El Dorado). Divino/Banifox `microdata` no longer needed if we go with supermarkets.

## Salto round (2026-12-16)

| Store | Result |
|---|---|
| elrevoltijo.com.uy (Salto) | WooCommerce. **Store API public**: `/wp-json/wc/store/v1/products?search=…` → name, sku (internal, **no barcode**), `prices.price` in minor units (`currency_minor_unit` 2), UYU, `is_in_stock`. Product pages have no Product JSON-LD. robots only blocks wp-admin/add-to-cart. |
| Felice (Salto branch since 2024-11) | no website found (felice.com.uy, felice.uy, supermercadofelice.com.uy don't resolve) → out |
| Tata (retry) | Gatsby SPA, sitemap 404, `noindex` → out |

Prices (UYU): Blue Patna 5 kg → El Revoltijo 220 (plain, "bolsa") · El Dorado 293 (plain) · Disco/Geant 309 (parboiled — different product!).
Blue Patna 500 g → El Revoltijo 28 · Geant 46 · Disco/Devoto 48 (check it's the same variety).
Matching: barcode for Disco/Devoto/Geant/El Dorado; **manual pick** for El Revoltijo (no barcode) — owner confirms the match once.

## Basket (2026-12-16) — stage 0 DONE
Seed basket in `spike/basket/basket.json`: 8 products, barcode-matched across Disco/Devoto/Geant/El Dorado,
name-matched at El Revoltijo (5 of 8). Two matches flagged `check` (Revoltijo aceite variety; 500 g rice parboiled?).
Fixtures (trimmed, for stage 1 tests) in `spike/fixtures/` → move to `fixtures/` in stage 1.
Gotchas found:
- Disco-group JSON-LD script tag is `type="application/ld&#x2B;json"` (entity-encoded `+`): select with a parser, never regex on the raw attribute.
- Disco-group gtin is 14 digits with leading 0 → GTIN-13 by stripping it.
- Same product, different barcode across chains happens (Coca-Cola Zero 2.25 L) → barcode match is a helper, the owner confirms.
- VTEX search needs `%20` for spaces (`+` → HTTP 400); one search ("manteca conaprole") gave HTTP 500 → treat 5xx as transient.
- Prices vary in both directions inside the group (Geant cheaper on some, pricier on others).
Scripts used: probe.sh, eldorado_search.py, gdu_check.py, revoltijo_search.py (spike only; not app code).
