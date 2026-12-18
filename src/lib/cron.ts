import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Db } from '../db';
import { scrapeRuns } from '../db/schema';
import { computeAlerts, deliverAlerts, queueAlerts } from './alert-run';
import { passwordMatches } from './auth';
import type { PoliteClient } from './polite-client';
import { deadRunReason } from './run-health';
import { runScrape, type ScrapeSummary } from './scrape';
import type { StoreId } from './stores';
import { escapeHtml } from './telegram';

// Daily Vercel Cron (vercel.json) for the stores GitHub Actions can't read. Vercel sends
// "Authorization: Bearer <CRON_SECRET>", never retries, and may deliver the same run twice.

export const CRON_STORES: StoreId[] = ['revoltijo'];
export const CRON_TRIGGER = 'vercel-cron';
const CRON_LOCK_MS = 5 * 60_000; // longest a Hobby function can live
const MIN_SECRET = 16; // shorter (or missing) secret = endpoint closed, never "open"

export function isCronRequest(headers: Headers, secret = process.env.CRON_SECRET): boolean {
  if (!secret || secret.length < MIN_SECRET) return false;
  return passwordMatches(headers.get('authorization') ?? '', `Bearer ${secret}`);
}

export type CronResult = Pick<ScrapeSummary, 'checkedOn' | 'ok' | 'failed' | 'skipped' | 'byError'> & {
  alerts: 'sent' | 'queued' | 'failed'; // queued/failed: they stay in the outbox for the next daily run
  problem: string | null; // set when nothing could be read
};

/**
 * Checks only CRON_STORES, then queues (and, with `send`, delivers) the alerts. Returns null when
 * another cron run is still open: a duplicate delivery must not ask the store twice.
 * A GitHub or admin run doesn't block it: Vercel won't retry, so the day would be lost.
 * With `send`, the owner is told when the run reads nothing or crashes.
 */
export async function runCron(opts: CronOptions): Promise<CronResult | null> {
  try {
    const r = await checkCronStores(opts);
    if (r?.problem) await notifyFailure(opts, r.problem);
    return r;
  } catch (e) {
    // Generic text on purpose: the error may carry connection details.
    await notifyFailure(opts, 'se cortó con un error (ver los logs de Vercel)');
    throw e;
  }
}

type CronOptions = {
  db: Db;
  client: PoliteClient;
  now?: () => Date;
  send?: (text: string) => Promise<void>;
  log?: (line: string) => void;
};

/** Best effort: a failed notification must not hide what happened to the run. */
async function notifyFailure({ send, log }: CronOptions, reason: string): Promise<void> {
  if (!send) return;
  try {
    await send(`⚠️ <b>Monitor de precios</b>: falló la corrida diaria de El Revoltijo: ${escapeHtml(reason)}`);
  } catch (e) {
    log?.(`failure notice NOT sent (${(e as Error).message})`);
  }
}

async function checkCronStores(opts: CronOptions): Promise<CronResult | null> {
  const { db, client, send, log } = opts;
  const now = opts.now ?? (() => new Date());
  const since = new Date(now().getTime() - CRON_LOCK_MS).toISOString();
  const [running] = await db
    .select({ id: scrapeRuns.id })
    .from(scrapeRuns)
    .where(and(eq(scrapeRuns.trigger, CRON_TRIGGER), isNull(scrapeRuns.finishedAt), gt(scrapeRuns.startedAt, since)))
    .limit(1);
  if (running) return null;

  const s = await runScrape({ db, client, now, log, trigger: CRON_TRIGGER, onlyStores: CRON_STORES });
  await queueAlerts(db, s.checkedOn, await computeAlerts(db, s.checkedOn));
  let alerts: CronResult['alerts'] = 'queued';
  if (send) {
    try {
      await deliverAlerts(db, s.checkedOn, send, now);
      alerts = 'sent';
    } catch (e) {
      alerts = 'failed';
      log?.(`alerts: NOT all sent (${(e as Error).message})`);
    }
  }
  const problem = deadRunReason(s);
  return { checkedOn: s.checkedOn, ok: s.ok, failed: s.failed, skipped: s.skipped, byError: s.byError, alerts, problem };
}
