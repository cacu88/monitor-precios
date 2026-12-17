import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getDb } from '../../../db';
import { findSimilar } from '../../../lib/admin';
import { isAdmin } from '../../../lib/auth';

const Body = z.object({ name: z.string().max(120), ean: z.string().max(20).nullish() });
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });

/** Admin only, JSON only: products that look like the one being created (warning, not a block). */
export const POST: APIRoute = async ({ request, cookies }) => {
  if (!isAdmin(cookies)) return json({ ok: false }, 401);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ ok: false }, 415);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ ok: false }, 400);
  return json({ ok: true, similar: await findSimilar(getDb(), parsed.data.name, parsed.data.ean ?? null) });
};
