import type { AstroCookies } from 'astro';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db';
import { settings } from '../db/schema';
import { isAdmin } from './auth';
import { DAY_COOKIE, DONE_COOKIE, KEEP_COOKIE, LIST_COOKIE, SKIP_COOKIE, parseDay, parseDone, parseList, parseMyStores, serializeList, serializeMyStores, STORES_COOKIE, writeCookie } from './shopper';

// "Mis tiendas" and the shopping list. Visitors: cookies of their browser. The logged-in owner:
// the settings table, so every device shows the same. Same text format in both places.

const PREFS = {
  stores: { cookie: STORES_COOKIE, key: 'my_stores', clean: (raw?: string) => serializeMyStores(parseMyStores(raw) ?? []) },
  list: { cookie: LIST_COOKIE, key: 'my_list', clean: (raw?: string) => serializeList(parseList(raw)) },
  done: { cookie: DONE_COOKIE, key: 'my_done', clean: (raw?: string) => [...parseDone(raw)].join(',') },
  day: { cookie: DAY_COOKIE, key: 'my_day', clean: (raw?: string) => String(parseDay(raw) ?? '') },
  keep: { cookie: KEEP_COOKIE, key: 'my_keep', clean: (raw?: string) => [...parseDone(raw)].join(',') },
  skip: { cookie: SKIP_COOKIE, key: 'my_skip', clean: (raw?: string) => [...parseDone(raw)].join(',') },
};
type Kind = keyof typeof PREFS;

async function ownerValue(db: Db, cookies: AstroCookies, kind: Kind, saved: Map<string, string>): Promise<string> {
  const { cookie, key, clean } = PREFS[kind];
  const value = saved.get(key);
  if (value !== undefined) return value; // '' is a choice too (all stores / emptied list)
  // Never saved in the database: take over what this browser already had.
  const own = clean(cookies.get(cookie)?.value);
  if (!own) return '';
  await db.insert(settings).values({ key, value: own }).onConflictDoNothing();
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  return row?.value ?? own;
}

/** `synced` = read from the database (logged-in owner), not from this browser. */
export async function loadPrefs(db: Db, cookies: AstroCookies) {
  if (!isAdmin(cookies)) {
    return { myStores: parseMyStores(cookies.get(STORES_COOKIE)?.value), list: parseList(cookies.get(LIST_COOKIE)?.value), done: parseDone(cookies.get(DONE_COOKIE)?.value), day: parseDay(cookies.get(DAY_COOKIE)?.value), keep: parseDone(cookies.get(KEEP_COOKIE)?.value), skip: parseDone(cookies.get(SKIP_COOKIE)?.value), synced: false };
  }
  const rows = await db.select().from(settings).where(inArray(settings.key, Object.values(PREFS).map((p) => p.key)));
  const saved = new Map(rows.map((r) => [r.key, r.value]));
  const [stores, list, done, day, keep, skip] = await Promise.all((['stores', 'list', 'done', 'day', 'keep', 'skip'] as const).map((k) => ownerValue(db, cookies, k, saved)));
  return { myStores: parseMyStores(stores), list: parseList(list), done: parseDone(done), day: parseDay(day), keep: parseDone(keep), skip: parseDone(skip), synced: true };
}

/** Always in this browser's cookie; also in the database for the owner (it survives the session's end). */
export async function savePref(db: () => Db, cookies: AstroCookies, kind: Kind, value: string, secure: boolean): Promise<void> {
  const { cookie, key } = PREFS[kind];
  if (isAdmin(cookies)) {
    await db().insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  }
  writeCookie(cookies, cookie, value, secure);
}
