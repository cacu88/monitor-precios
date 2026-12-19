import type { APIRoute } from 'astro';
import { getDb } from '../../db';
import { todayInMontevideo } from '../../lib/dates';
import { csvResponse, historyRows } from '../../lib/export';
import { loadHistory } from '../../lib/queries';

/** `?producto=<id>` limits it to one product. */
export const GET: APIRoute = async ({ url }) => {
  const raw = url.searchParams.get('producto');
  const id = raw == null ? null : Number(raw);
  if (id != null && !(Number.isInteger(id) && id > 0)) return new Response('Producto inválido', { status: 400 });
  const today = todayInMontevideo();
  const data = await loadHistory(getDb(), today, id);
  if (id != null && !data.products.length) return new Response('No existe ese producto', { status: 404 });
  return csvResponse(historyRows(data.products, data.listings, data.checks), url, `historial-${today}.csv`);
};
