import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import * as schema from './schema';

export type Db = LibSQLDatabase<typeof schema>;

/** Read at call time (process.env, never import.meta.env: secrets must not be inlined at build). */
export function createDb(url = process.env.DATABASE_URL || 'file:local.db', authToken = process.env.DATABASE_AUTH_TOKEN): { db: Db; client: Client } {
  if (url.startsWith('file:') && process.env.VERCEL) {
    // On Vercel a missing DATABASE_URL must fail loudly, not write to a throwaway file.
    throw new Error('DATABASE_URL is not set');
  }
  const client = createClient({ url, authToken: authToken || undefined });
  return { db: drizzle(client, { schema }), client };
}

let cached: Db | null = null;
export function getDb(): Db {
  cached ??= createDb().db;
  return cached;
}
