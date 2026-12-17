import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Db } from '../db';
import { loginFailures } from '../db/schema';

// One admin password (ADMIN_PASSWORD). Login stores a SIGNED cookie with its expiry: nobody can
// forge it without the password, and changing the password logs everyone out. Same design as
// mis-gastos and bot-turnos.

export const SESSION_COOKIE = 'admin_session';
export const SESSION_DAYS = 7;
const MIN_PASSWORD = 12; // shorter (or missing) password = admin disabled, never "open"

export function adminPassword(env = process.env.ADMIN_PASSWORD): string | null {
  return env && env.length >= MIN_PASSWORD ? env : null;
}

/** Constant-time compare (hashing first makes lengths equal). */
export function passwordMatches(input: string, password: string): boolean {
  const a = createHash('sha256').update(input).digest();
  const b = createHash('sha256').update(password).digest();
  return timingSafeEqual(a, b);
}

function signature(expires: number, password: string): string {
  return createHmac('sha256', password).update(`admin:${expires}`).digest('hex');
}

export function createSession(password: string, now = Date.now()): string {
  const expires = now + SESSION_DAYS * 86_400_000;
  return `${expires}.${signature(expires, password)}`;
}

export function isValidSession(token: string | undefined, password: string | null, now = Date.now()): boolean {
  if (!token || !password) return false;
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  if (Number(m[1]) <= now) return false;
  return timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(signature(Number(m[1]), password), 'hex'));
}

// Lockout per hashed IP: a stranger can't lock the owner out from another IP.
export const MAX_FAILURES = 10;
export const LOCK_MINUTES = 15;

export function ipHash(ip: string): string {
  return createHash('sha256').update(`login:${ip}`).digest('hex').slice(0, 32);
}

// On Vercel, x-forwarded-for is set by Vercel to the visitor's IP (a client-sent value is
// overwritten; verified on facturas-ia's deploy). Elsewhere this header is spoofable.
// No IP → all such requests share one bucket "unknown": they can lock each other, not the owner's IP.
export function clientIp(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || 'unknown';
}

/**
 * Every attempt is written BEFORE the password is checked, and only then counted, so parallel
 * requests can't all slip under the limit. Success deletes its own row. Returns the row id, or
 * null when this IP is locked.
 */
export async function startLoginAttempt(db: Db, ip: string, now = Date.now()): Promise<number | null> {
  const hash = ipHash(ip);
  const [row] = await db.insert(loginFailures).values({ at: now, ipHash: hash }).returning({ id: loginFailures.id });
  const recent = await db
    .select({ id: loginFailures.id })
    .from(loginFailures)
    .where(and(eq(loginFailures.ipHash, hash), gt(loginFailures.at, now - LOCK_MINUTES * 60_000)));
  await db.delete(loginFailures).where(lt(loginFailures.at, now - 86_400_000));
  if (recent.length <= MAX_FAILURES) return row.id;
  await db.delete(loginFailures).where(eq(loginFailures.id, row.id));
  return null;
}

export async function loginSucceeded(db: Db, attemptId: number): Promise<void> {
  await db.delete(loginFailures).where(eq(loginFailures.id, attemptId));
}

type CookieJar = { get(name: string): { value: string } | undefined };

/** For pages and endpoints: does this request carry a valid admin session? */
export function isAdmin(cookies: CookieJar): boolean {
  return isValidSession(cookies.get(SESSION_COOKIE)?.value, adminPassword());
}
