import type { APIRoute } from 'astro';
import { getDb } from '../db';
import { loadPrefs, savePref } from '../lib/prefs';
import { applyItemOp, MAX_ITEMS, MAX_QTY, parseDay, serializeList, serializeMyStores } from '../lib/shopper';
import { parseSwapOp } from '../lib/swaps';
import { weighOf } from '../lib/weight';
import { products } from '../db/schema';
import { eq } from 'drizzle-orm';

// Saves a visitor's choices (form POST; Astro's checkOrigin rejects cross-site forms) and goes back.
// Only two pages can be returned to: never an arbitrary URL.
const BACK: Record<string, string> = { lista: '/', productos: '/productos', ahorros: '/?ahorros=1#ahorros' };

export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response('Formulario inválido', { status: 400 });
  }
  const secure = url.protocol === 'https:';
  if (form.get('kind') === 'stores') {
    await savePref(getDb, cookies, 'stores', serializeMyStores(form.getAll('store').map(String)), secure);
  } else if (form.get('kind') === 'list') {
    const list = new Map<number, number>();
    for (const [key, value] of form) {
      const m = /^qty_(\d{1,9})$/.exec(key);
      const qty = Number(String(value).trim() || '0');
      if (m && Number.isInteger(qty) && qty >= 1) list.set(Number(m[1]), Math.min(qty, MAX_QTY));
    }
    await savePref(getDb, cookies, 'list', serializeList(list), secure);
    await savePref(getDb, cookies, 'done', '', secure);
  } else if (form.get('kind') === 'day') {
    await savePref(getDb, cookies, 'day', String(parseDay(String(form.get('day'))) ?? ''), secure);
  } else if (form.get('kind') === 'swap') {
    // "Buscar ahorros": accept a swap, or say what not to propose again.
    const op = String(form.get('op'));
    const before = await loadPrefs(getDb(), cookies);
    const swap = parseSwapOp(op);
    const mark = /^(keep|skip):(\d{1,9})$/.exec(op);
    if (swap) {
      if (before.list.has(swap.from)) {
        const list = new Map(before.list);
        list.delete(swap.from);
        list.set(swap.to, Math.min((list.get(swap.to) ?? 0) + swap.qty, MAX_QTY));
        await savePref(getDb, cookies, 'list', serializeList(list), secure);
        if (before.done.has(swap.from)) await savePref(getDb, cookies, 'done', [...before.done].filter((d) => d !== swap.from).join(','), secure);
      }
    } else if (mark && Number(mark[2]) > 0) {
      const kind = mark[1] as 'keep' | 'skip';
      const set = new Set(before[kind]).add(Number(mark[2]));
      await savePref(getDb, cookies, kind, [...set].slice(-MAX_ITEMS).join(','), secure);
    } else if (op === 'reset:0') {
      await savePref(getDb, cookies, 'keep', '', secure);
      await savePref(getDb, cookies, 'skip', '', secure);
    } else return new Response('Acción inválida', { status: 400 });
  } else if (form.get('kind') === 'item') {
    const before = await loadPrefs(getDb(), cookies);
    const op = String(form.get('op'));
    // Weighed products ("(por kg)") move by grams: look the product up only for the ops that need it.
    const id = /^(?:add|inc|dec):(\d{1,9})$/.exec(op)?.[1];
    const [p] = id ? await getDb().select({ name: products.name, kind: products.kind }).from(products).where(eq(products.id, Number(id))) : [];
    const weigh = p ? weighOf(p) : null;
    const after = applyItemOp(before, op, () => weigh);
    if (!after) return new Response('Acción inválida', { status: 400 });
    const [list, done] = [serializeList(after.list), [...after.done].join(',')];
    if (list !== serializeList(before.list)) await savePref(getDb, cookies, 'list', list, secure);
    if (done !== [...before.done].join(',')) await savePref(getDb, cookies, 'done', done, secure);
  }
  const back = String(form.get('back'));
  return redirect(Object.hasOwn(BACK, back) ? BACK[back] : '/', 303); // not "toString" & co.
};
