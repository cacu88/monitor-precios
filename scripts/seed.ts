// Loads the demo basket (spike/basket/basket.json) into the database. Idempotent (by EAN).
// "My price" is a made-up demo price for a small grocery: the chains' average rounded to $5.
import { sql } from 'drizzle-orm';
import { createDb } from '../src/db';
import { listings, products } from '../src/db/schema';
import { normalizeGtin } from '../src/lib/gtin';
import type { StoreId } from '../src/lib/stores';

type BasketItem = { name: string; ean: string; gdu: string; eldorado: boolean; revoltijo: number | null; prices: Record<string, number> };
const basket: { products: BasketItem[] } = await Bun.file(new URL('../spike/basket/basket.json', import.meta.url)).json();

const target = process.env.DATABASE_URL || 'file:local.db';
console.log(`seeding ${target.startsWith('file:') ? target : new URL(target).host}`); // host only, never the token
const { db, client } = createDb();
try {
  for (const item of basket.products) {
    const ean = normalizeGtin(item.ean);
    if (!ean) throw new Error(`bad EAN in basket: ${item.ean}`);
    const chain = ['disco', 'devoto', 'geant', 'eldorado'].map((s) => item.prices[s]).filter((v): v is number => v != null && v > 0);
    if (!chain.length) throw new Error(`no chain prices for ${item.name}`);
    const myPriceCents = Math.max(500, Math.round(chain.reduce((a, b) => a + b, 0) / chain.length / 5) * 500);
    const [p] = await db
      .insert(products)
      .values({ name: item.name, ean, myPriceCents, currency: 'UYU' })
      .onConflictDoUpdate({ target: products.ean, set: { name: item.name, myPriceCents } })
      .returning({ id: products.id });
    const refs: [StoreId, string][] = [['disco', item.gdu], ['devoto', item.gdu], ['geant', item.gdu]];
    if (item.eldorado) refs.push(['eldorado', ean]);
    if (item.revoltijo != null) refs.push(['revoltijo', String(item.revoltijo)]);
    for (const [store, ref] of refs) {
      // A changed ref in basket.json (store renamed a slug) updates the listing instead of being ignored.
      await db.insert(listings).values({ productId: p.id, store, ref }).onConflictDoUpdate({ target: [listings.productId, listings.store], set: { ref } });
    }
    console.log(`${item.name.padEnd(42)} my price $${myPriceCents / 100}  ${refs.length} stores`);
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(listings);
  console.log(`listings: ${n}`);
} finally {
  client.close();
}
