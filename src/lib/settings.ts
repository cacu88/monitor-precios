import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { settings } from '../db/schema';
import { parseMyStores, serializeMyStores } from './shopper';
import type { StoreId } from './stores';

// Owner-level settings (one row per key). The owner's own stores and list are here too (prefs.ts).
const ALERT_STORES = 'alert_stores';

/** Stores that raise Telegram alerts; null = every store (nothing saved, or all chosen). */
export async function getAlertStores(db: Db): Promise<Set<StoreId> | null> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, ALERT_STORES));
  return parseMyStores(row?.value);
}

/** Returns false (and saves nothing) when no valid store was chosen: "none" would read back as "all". */
export async function setAlertStores(db: Db, ids: Iterable<string>): Promise<boolean> {
  const valid = [...ids];
  const value = serializeMyStores(valid);
  if (!value && !parseMyStores(valid.join(','))) return false;
  await db.insert(settings).values({ key: ALERT_STORES, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  return true;
}
