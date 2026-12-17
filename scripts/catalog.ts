// Weekly job: `bun run catalog`. Copies the product list (names + refs) of Disco, Devoto and Geant
// from their public sitemaps into the `catalog` table, for the admin's name search.
// About 6 requests per store (robots + sitemap index + 2 sitemaps), with the usual delays.
import { createDb } from '../src/db';
import { CATALOG_STORES, fetchStoreRefs, saveCatalog } from '../src/lib/catalog';
import { todayInMontevideo } from '../src/lib/dates';
import { PoliteClient } from '../src/lib/polite-client';

if (process.env.CI && !process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (add it as a repository secret).');
  process.exit(1);
}
const started = Date.now();
const client = new PoliteClient({ timeoutMs: 60_000 }); // a 7 MB sitemap takes longer than a product page
const lists = Object.fromEntries(
  await Promise.all(CATALOG_STORES.map(async (s) => [s, await fetchStoreRefs(client, s, (l) => console.log(l))] as const)),
);
const read = CATALOG_STORES.filter((s) => lists[s]);
if (!read.length) {
  console.error('no store could be read: catalog unchanged');
  process.exit(1);
}
const { db, client: dbClient } = createDb();
try {
  const r = await saveCatalog(db, Object.fromEntries(read.map((s) => [s, lists[s]!])), todayInMontevideo());
  console.log(`catalog: ${r.saved} products saved, ${r.deleted} removed, stores read: ${read.join(', ')} (${Math.round((Date.now() - started) / 1000)} s)`);
  if (read.length < CATALOG_STORES.length) process.exitCode = 1; // visible in Actions; the rest was saved
} finally {
  dbClient.close();
}
