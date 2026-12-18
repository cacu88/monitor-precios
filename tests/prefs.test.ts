import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AstroCookies } from 'astro';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { settings } from '../src/db/schema';
import { createSession, SESSION_COOKIE } from '../src/lib/auth';
import { loadPrefs, savePref } from '../src/lib/prefs';

const PASSWORD = 'prefs-test-password';
const before = process.env.ADMIN_PASSWORD;
let dir: string;
let db: Db;
let close: () => void;

beforeEach(async () => {
  process.env.ADMIN_PASSWORD = PASSWORD;
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-prefs-'));
  const c = createDb(`file:${join(dir, 't.db')}`);
  db = c.db;
  close = () => c.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
});
afterEach(() => {
  if (before === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = before;
  close();
  rmSync(dir, { recursive: true, force: true });
});

/** One browser's cookies. */
function browser(owner: boolean, initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  if (owner) jar.set(SESSION_COOKIE, createSession(PASSWORD));
  return {
    get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  } as unknown as AstroCookies;
}
const save = (b: AstroCookies, kind: 'stores' | 'list' | 'done', value: string) => savePref(() => db, b, kind, value, true);

describe('prefs', () => {
  test('owner: what one device saves, the other one sees', async () => {
    const [pc, phone] = [browser(true), browser(true)];
    await save(pc, 'stores', 'revoltijo');
    await save(pc, 'list', '1:2');
    await save(pc, 'done', '1');
    expect(await loadPrefs(db, phone)).toEqual({ myStores: new Set(['revoltijo']), list: new Map([[1, 2]]), done: new Set([1]), day: null, keep: new Set(), skip: new Set(), synced: true });
  });

  test('visitors: only their cookies; never read or write the database', async () => {
    await save(browser(true), 'list', '1:2');
    const visitor = browser(false);
    await savePref(() => { throw new Error('a visitor must not touch the database'); }, visitor, 'list', '7:1', true);
    expect((await loadPrefs(db, visitor)).list).toEqual(new Map([[7, 1]]));
    expect((await loadPrefs(db, browser(true))).list).toEqual(new Map([[1, 2]]));
    const forged = browser(false, { [SESSION_COOKIE]: `${Date.now() + 1e6}.${'0'.repeat(64)}` });
    expect(await loadPrefs(db, forged)).toEqual({ myStores: null, list: new Map(), done: new Set(), day: null, keep: new Set(), skip: new Set(), synced: false });
  });

  test('first time: an empty device saves nothing, then the one with cookies is taken over (cleaned)', async () => {
    expect((await loadPrefs(db, browser(true))).list.size).toBe(0);
    expect(await db.select().from(settings)).toHaveLength(0);
    await loadPrefs(db, browser(true, { mi_lista: '3:4,x:1', mis_tiendas: 'nope,disco' }));
    expect(await loadPrefs(db, browser(true, { mi_lista: '9:9' }))).toEqual({ myStores: new Set(['disco']), list: new Map([[3, 4]]), done: new Set(), day: null, keep: new Set(), skip: new Set(), synced: true });
  });

  test("an emptied list and 'all stores' stay that way: an old cookie doesn't bring them back", async () => {
    const pc = browser(true, { mi_lista: '3:4', mis_tiendas: 'disco' });
    await loadPrefs(db, pc);
    await save(pc, 'list', '');
    await save(pc, 'stores', '');
    const old = browser(true, { mi_lista: '3:4', mis_tiendas: 'disco' });
    expect(await loadPrefs(db, old)).toEqual({ myStores: null, list: new Map(), done: new Set(), day: null, keep: new Set(), skip: new Set(), synced: true });
  });
});
