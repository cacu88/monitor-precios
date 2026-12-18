import type { APIRoute } from 'astro';
import { getDb } from '../db';
import { loadPrefs, savePref } from '../lib/prefs';
import { applyItemOp, MAX_QTY, parseDay, serializeList, serializeMyStores } from '../lib/shopper';

// Saves a visitor's choices (form POST; Astro's checkOrigin rejects cross-site forms) and goes back.
// Only two pages can be returned to: never an arbitrary URL.
const BACK: Record<string, string> = { lista: '/', productos: '/productos' };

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
  } else if (form.get('kind') === 'item') {
    const before = await loadPrefs(getDb(), cookies);
    const after = applyItemOp(before, String(form.get('op')));
    if (!after) return new Response('Acción inválida', { status: 400 });
    const [list, done] = [serializeList(after.list), [...after.done].join(',')];
    if (list !== serializeList(before.list)) await savePref(getDb, cookies, 'list', list, secure);
    if (done !== [...before.done].join(',')) await savePref(getDb, cookies, 'done', done, secure);
  }
  const back = String(form.get('back'));
  return redirect(Object.hasOwn(BACK, back) ? BACK[back] : '/', 303); // not "toString" & co.
};
