// Usage: bun run check <store> <ref> [<store> <ref> ...]
// Real network, polite client (robots + delays). Example:
//   bun run check disco yerba-canarias-1-kg/649007 eldorado 7730241003654 revoltijo 23405
import { PoliteClient } from '../src/lib/polite-client';
import { checkListing, isStoreId, STORES } from '../src/lib/stores';
import { formatCents } from '../src/lib/money';

const args = process.argv.slice(2);
if (!args.length || args.length % 2) {
  console.error(`usage: bun run check <store> <ref> ...  (stores: ${Object.keys(STORES).join(', ')})`);
  process.exit(2);
}
const client = new PoliteClient();
for (let i = 0; i < args.length; i += 2) {
  const [store, ref] = [args[i], args[i + 1]];
  if (!isStoreId(store)) {
    console.error(`unknown store: ${store}`);
    process.exit(2);
  }
  const r = await checkListing(client, store, ref);
  console.log(
    r.ok
      ? `${STORES[store].name.padEnd(12)} ${formatCents(r.priceCents, r.currency).padEnd(10)} stock:${r.stock.padEnd(8)} ${r.gtin ?? '-'}  ${r.name ?? ''}`
      : `${STORES[store].name.padEnd(12)} ERROR ${r.error}${r.detail ? ` (${r.detail})` : ''}`,
  );
}
