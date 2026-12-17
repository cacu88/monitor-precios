import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../../db';
import { products } from '../../../db/schema';
import { InputError, previewListing, searchStore } from '../../../lib/admin';
import { isAdmin } from '../../../lib/auth';
import { fakeStoreOptions, fakeStoresEnabled } from '../../../lib/fake-stores';
import { PoliteClient } from '../../../lib/polite-client';
import { isStoreId } from '../../../lib/stores';
import { normalizeGtin } from '../../../lib/gtin';

const Body = z.object({
  productId: z.number().int().positive().optional(), // absent on the one-step "new product" page
  ean: z.string().max(20).optional(), // the barcode known so far, when there's no product yet
  store: z.string().refine(isStoreId),
  ref: z.string().max(300).optional(),
  search: z.string().max(60).optional(),
});

// Shared while this server instance is warm, so "Buscar" + "Usar" keep the per-store delay and
// robots.txt is fetched once. Renewed every 10 min so a store that blocked us isn't skipped forever.
let shared: { client: PoliteClient; at: number } | null = null;
function previewClient(): PoliteClient {
  if (fakeStoresEnabled()) return new PoliteClient(fakeStoreOptions());
  if (!shared || Date.now() - shared.at > 10 * 60_000) {
    shared = { client: new PoliteClient({ guard: {}, minDelayMs: 2000, timeoutMs: 8000 }), at: Date.now() };
  }
  return shared.client;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });

/**
 * Admin only. Asks a store for one product (or searches El Revoltijo) from our server, so the
 * client has the SSRF guard on every hop. JSON only: a cross-site HTML form can't send it, and
 * the session cookie is SameSite=Strict.
 */
export const POST: APIRoute = async ({ request, cookies }) => {
  if (!isAdmin(cookies)) return json({ ok: false, message: 'No autorizado' }, 401);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ ok: false, message: 'JSON only' }, 415);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, message: 'Pedido inválido' }, 400);
  const { productId, ref, search, ean } = parsed.data;
  const store = parsed.data.store as Parameters<typeof previewListing>[1];

  let product: { ean: string | null } = { ean: ean ? normalizeGtin(ean) : null };
  if (productId != null) {
    const [row] = await getDb().select({ ean: products.ean }).from(products).where(eq(products.id, productId));
    if (!row) return json({ ok: false, message: 'Ese producto ya no existe' }, 404);
    product = row;
  }
  const client = previewClient();

  if (search != null) {
    try {
      return json({ ok: true, hits: await searchStore(client, getDb(), store, search) });
    } catch (e) {
      if (e instanceof InputError) return json({ ok: false, message: e.message });
      throw e;
    }
  }
  const r = await previewListing(client, store, ref ?? '', product.ean);
  const eanWarning =
    r.ok && r.gtin && product.ean && r.gtin !== product.ean
      ? `Ojo: el código de barras de la tienda (${r.gtin}) no es el del producto (${product.ean}).`
      : null;
  return json({ ...r, eanWarning });
};
