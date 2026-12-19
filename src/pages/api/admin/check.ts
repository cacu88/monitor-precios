import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getDb } from '../../../db';
import { checkNow, InputError } from '../../../lib/admin';
import { isAdmin } from '../../../lib/auth';
import { fakeStoresEnabled, serverStoreOptions } from '../../../lib/fake-stores';
import { PoliteClient } from '../../../lib/polite-client';

/** ~20 s per request at 2–3 s between products; stores run in parallel. */
const MAX_PER_STORE = 8;

const Body = z.object({
  productId: z.number().int().positive().nullish(),
  since: z.iso.datetime().nullish(), // absent on the first batch
});

// Kept across batches on a warm instance: the per-store delay and robots.txt carry over.
let shared: { client: PoliteClient; at: number } | null = null;
function checkClient(): PoliteClient {
  if (fakeStoresEnabled()) return new PoliteClient(serverStoreOptions());
  if (!shared || Date.now() - shared.at > 10 * 60_000) shared = { client: new PoliteClient(serverStoreOptions()), at: Date.now() };
  return shared.client;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });

/** Admin only, JSON only (same rules as the preview): one batch of "check now". */
export const POST: APIRoute = async ({ request, cookies }) => {
  if (!isAdmin(cookies)) return json({ ok: false, message: 'La sesión venció: volvé a entrar.' }, 401);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ ok: false, message: 'JSON only' }, 415);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, message: 'Pedido inválido' }, 400);
  const since = parsed.data.since ?? new Date().toISOString();
  try {
    const s = await checkNow(getDb(), checkClient(), parsed.data.productId ?? null, undefined, { maxPerStore: MAX_PER_STORE, attemptedSince: since });
    return json({ ok: true, batch: { since, ok: s.ok, failed: s.failed, skipped: s.skipped, remaining: s.remaining } });
  } catch (e) {
    if (e instanceof InputError) return json({ ok: false, message: e.message });
    throw e;
  }
};
