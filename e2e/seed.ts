// Fresh database for the screen tests (e2e/.tmp), never local.db or Turso.
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb } from '../src/db';
import { listings, priceChecks, products } from '../src/db/schema';
import { saveCatalog } from '../src/lib/catalog';
import { minusDays, todayInMontevideo } from '../src/lib/dates';
import { E2E_DB, E2E_DB_PATH } from './data';

rmSync(dirname(E2E_DB_PATH), { recursive: true, force: true });
mkdirSync(dirname(E2E_DB_PATH), { recursive: true });
const { db, client } = createDb(E2E_DB, '');
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });

const today = todayInMontevideo();
const [yerba, arroz] = await db
  .insert(products)
  .values([
    { name: 'Yerba Canarias 1 kg', ean: '7730241003654', myPriceCents: 20000 },
    { name: 'Arroz Blue Patna 1 kg', ean: '7730114000117', myPriceCents: 6500 },
  ])
  .returning();
const ls = await db
  .insert(listings)
  .values([
    { productId: yerba.id, store: 'disco', ref: 'yerba-canarias-1-kg/1' },
    { productId: yerba.id, store: 'eldorado', ref: '7730241003654' },
    { productId: arroz.id, store: 'disco', ref: 'arroz-blue-patna-1-kg/2' },
  ])
  .returning();
// 10 days of history; El Dorado's yerba drops below my price, and Disco's arroz failed today.
const rows = [];
for (let i = 9; i >= 0; i--) {
  const day = minusDays(today, i);
  const base = { checkedOn: day, checkedAt: `${day}T09:00:00Z`, ok: true, currency: 'UYU' as const, adapter: 'jsonld' };
  rows.push({ ...base, listingId: ls[0].id, priceCents: 20500 - i * 10, stock: 'unknown' as const });
  rows.push({ ...base, listingId: ls[1].id, adapter: 'vtex', priceCents: i > 3 ? 21000 : 19500, regularCents: i > 3 ? null : 21000, stock: 'in' as const }); // the drop is an offer
  rows.push(i === 0 ? { ...base, listingId: ls[2].id, ok: false, error: 'blocked' } : { ...base, listingId: ls[2].id, priceCents: 6000, stock: 'unknown' as const });
}
await db.insert(priceChecks).values(rows);
const disco = new Set(['arroz-parboiled-blue-patna-5-kg/379159', 'arroz-patna-green-chef-1-kg/521120']);
await saveCatalog(db, { disco, devoto: disco, geant: new Set() }, today);
await db.insert(products).values({ name: 'Arroz Blue Patna 5 kg', ean: null, myPriceCents: 30000 });
client.close();
console.log(`e2e db ready (${rows.length} checks)`);
