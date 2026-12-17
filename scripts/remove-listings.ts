// Takes stores off products (a store that stopped selling something): deletes those listings with
// their price history. File: [{ name, store }]. Shows what it will remove and asks first.
//   bun run prod:remove-listings backups/<file>.json
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createDb } from '../src/db';
import { alertsSent, listings, priceChecks, products } from '../src/db/schema';
import { isStoreId, STORES, type StoreId } from '../src/lib/stores';

const File = z.array(z.object({ name: z.string().min(2), store: z.string().refine(isStoreId, 'tienda desconocida') }));

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const file = process.argv[2];
if (!file) throw new Error('usage: remove-listings <file>');
const { db, client } = createDb(url);
try {
  console.log(`Base: ${url.startsWith('file:') ? url : new URL(url).host}`); // host only, never the token
  const wanted = File.parse(await Bun.file(file).json());
  const all = await db.select({ id: products.id, name: products.name }).from(products);
  const found: { id: number; label: string }[] = [];
  for (const w of wanted) {
    const p = all.find((x) => x.name.toLowerCase() === w.name.toLowerCase());
    const where = `${w.name} · ${STORES[w.store as StoreId].name}`;
    if (!p) { console.log(`  no existe el producto, se saltea: ${w.name}`); continue; }
    const [l] = await db.select({ id: listings.id }).from(listings).where(and(eq(listings.productId, p.id), eq(listings.store, w.store)));
    if (!l) { console.log(`  no tiene esa tienda, se saltea: ${where}`); continue; }
    const [last] = await db.select().from(priceChecks).where(eq(priceChecks.listingId, l.id)).orderBy(desc(priceChecks.checkedOn)).limit(1);
    const state = !last ? 'sin revisar' : last.ok ? `último precio ${last.priceCents! / 100} (${last.checkedOn})` : `error ${last.checkedOn}: ${last.error}`;
    console.log(`  - ${where} (${state})`);
    found.push({ id: l.id, label: where });
  }
  if (!found.length) throw new Error('nada para quitar');
  if (prompt(`Se van a quitar ${found.length} tiendas con su historial de precios.\nEscribí QUITAR para seguir:`)?.trim() !== 'QUITAR') throw new Error('cancelado, no se quitó nada');
  await db.transaction(async (tx) => {
    for (const f of found) {
      // The foreign keys cascade too; explicit in case a connection has them off.
      await tx.delete(alertsSent).where(eq(alertsSent.listingId, f.id));
      await tx.delete(priceChecks).where(eq(priceChecks.listingId, f.id));
      await tx.delete(listings).where(eq(listings.id, f.id));
    }
  });
  console.log(`Listo: ${found.length} tiendas quitadas.`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  client.close();
}
