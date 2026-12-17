// Deletes every product with its stores, price history and alerts, and empties the owner's list.
// Saves a copy first (backups/, not in git) and asks before deleting. Undo:
//   bun run prod:reset-products --restore backups/<file>.json   (only into an empty database)
// Kept: chosen stores, alert stores, name-search catalog, run log. Ids are never reused
// (AUTOINCREMENT), so old lists in visitors' cookies can't point to new products.
import { mkdirSync } from 'node:fs';
import { inArray, sql } from 'drizzle-orm';
import { createDb } from '../src/db';
import { alertsSent, listings, priceChecks, products, settings } from '../src/db/schema';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const restore = process.argv[2] === '--restore' ? process.argv[3] : null;
if (process.argv.length > 2 && !restore) throw new Error('usage: reset-products [--restore <file>]');
const { db, client } = createDb(url);
const LIST_KEYS = ['my_list', 'my_done'];
const ask = (text: string, word: string) => prompt(`${text}\nEscribí ${word} para seguir:`)?.trim() === word;

try {
  console.log(`Base: ${url.startsWith('file:') ? url : new URL(url).host}`); // host only, never the token
  const data = {
    products: await db.select().from(products),
    listings: await db.select().from(listings),
    priceChecks: await db.select().from(priceChecks),
    alertsSent: await db.select().from(alertsSent),
    settings: await db.select().from(settings).where(inArray(settings.key, LIST_KEYS)),
  };
  const count = (d: typeof data) => `${d.products.length} productos, ${d.listings.length} tiendas de productos, ${d.priceChecks.length} precios, ${d.alertsSent.length} avisos`;

  if (restore) {
    const saved = (await Bun.file(restore).json()) as typeof data;
    if (data.products.length) throw new Error('la base ya tiene productos: no se restaura encima');
    if (!ask(`Se van a restaurar: ${count(saved)}.`, 'RESTAURAR')) throw new Error('cancelado, no se cambió nada');
    await db.transaction(async (tx) => {
      const chunks = <T>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / 200) }, (_, i) => rows.slice(i * 200, (i + 1) * 200));
      for (const c of chunks(saved.products)) await tx.insert(products).values(c);
      for (const c of chunks(saved.listings)) await tx.insert(listings).values(c);
      for (const c of chunks(saved.priceChecks)) await tx.insert(priceChecks).values(c);
      for (const c of chunks(saved.alertsSent)) await tx.insert(alertsSent).values(c);
      for (const s of saved.settings) await tx.insert(settings).values(s).onConflictDoUpdate({ target: settings.key, set: { value: s.value } });
    });
    console.log('Restaurado.');
  } else {
    console.log(`Hay: ${count(data)}.`);
    for (const p of data.products) console.log(`  - ${p.name}`);
    mkdirSync('backups', { recursive: true });
    const file = `backups/products-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await Bun.write(file, JSON.stringify(data, null, 1));
    if (count(await Bun.file(file).json()) !== count(data)) throw new Error('la copia no quedó bien: no se borró nada');
    console.log(`Copia guardada en ${file}`);
    if (!ask('Se va a borrar TODO lo de arriba.', 'BORRAR')) throw new Error('cancelado, no se borró nada');
    await db.transaction(async (tx) => {
      await tx.delete(alertsSent);
      await tx.delete(priceChecks);
      await tx.delete(listings);
      await tx.delete(products);
      // '' and not a deleted row: otherwise a browser's old list would be taken over again (prefs.ts).
      for (const key of LIST_KEYS) await tx.insert(settings).values({ key, value: '' }).onConflictDoUpdate({ target: settings.key, set: { value: '' } });
    });
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(products);
    console.log(`Listo: quedan ${n} productos.`);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  client.close();
}
