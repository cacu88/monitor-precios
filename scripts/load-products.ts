// Loads products with their stores from a JSON file into an EMPTY database, writes them in the
// owner's shopping list, and reads today's prices. File: [{ name, qty, ean, stores: { disco: ref, … } }]
//   bun run prod:load-products backups/<file>.json
// With --append it only adds products whose name isn't there yet (other brands to compare) and
// leaves the shopping list alone; qty may then be left out.
import { z } from 'zod';
import { createDb } from '../src/db';
import { listings, products, settings } from '../src/db/schema';
import { parseRefInput } from '../src/lib/admin';
import { computeAlerts, queueAlerts } from '../src/lib/alert-run';
import { PoliteClient } from '../src/lib/polite-client';
import { runScrape } from '../src/lib/scrape';
import { MAX_QTY, serializeList } from '../src/lib/shopper';
import { isStoreId, type StoreId } from '../src/lib/stores';

const File = z.array(
  z.object({ name: z.string().min(2).max(120), qty: z.number().int().min(1).max(MAX_QTY).default(1), ean: z.string().nullable(), stores: z.record(z.string(), z.string()) }),
);

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const append = process.argv.includes('--append');
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) throw new Error('usage: load-products <file> [--append]');
const { db, client } = createDb(url);
try {
  console.log(`Base: ${url.startsWith('file:') ? url : new URL(url).host}`); // host only, never the token
  let items = File.parse(await Bun.file(file).json()).map((p) => ({
    ...p,
    refs: Object.entries(p.stores).map(([store, ref]) => {
      if (!isStoreId(store)) throw new Error(`tienda desconocida: ${store}`);
      return { store: store as StoreId, ref: parseRefInput(store, ref, p.ean) };
    }),
  }));
  const existing = new Set((await db.select({ name: products.name }).from(products)).map((p) => p.name.toLowerCase()));
  if (existing.size && !append) throw new Error(`La base tiene ${existing.size} productos. Primero corré: bun run prod:reset-products (o usá --append para sumar)`);
  const skipped = items.filter((p) => existing.has(p.name.toLowerCase()));
  for (const p of skipped) console.log(`  ya está, se saltea: ${p.name}`);
  items = items.filter((p) => !existing.has(p.name.toLowerCase()));
  if (!items.length) throw new Error('no hay productos nuevos para agregar');
  for (const p of items) console.log(`  ${append ? '' : `${p.qty} × `}${p.name} (${p.refs.map((r) => r.store).join(', ')})`);
  const word = append ? 'AGREGAR' : 'CARGAR';
  const what = append ? `Se van a agregar ${items.length} productos (tu lista no cambia).` : `Se van a cargar ${items.length} productos y tu lista.`;
  if (prompt(`${what}\nEscribí ${word} para seguir:`)?.trim() !== word) throw new Error('cancelado, no se cargó nada');

  await db.transaction(async (tx) => {
    const list = new Map<number, number>();
    for (const p of items) {
      const [{ id }] = await tx.insert(products).values({ name: p.name, ean: p.ean }).returning({ id: products.id });
      await tx.insert(listings).values(p.refs.map((r) => ({ ...r, productId: id })));
      list.set(id, p.qty);
    }
    if (!append) for (const [key, value] of [['my_list', serializeList(list)], ['my_done', '']]) {
      await tx.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
    }
  });
  console.log(`${append ? 'Productos agregados' : 'Productos y lista cargados'}. Leyendo precios (un par de minutos)…`);
  const s = await runScrape({ db, client: new PoliteClient(), trigger: 'local', log: (l) => console.log(`  ${l}`) });
  await queueAlerts(db, s.checkedOn, await computeAlerts(db, s.checkedOn));
  console.log(`Listo: ${s.ok} precios leídos, ${s.failed} con error.`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  client.close();
}
