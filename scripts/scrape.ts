// Daily job: `bun run scrape`. Uses DATABASE_URL / DATABASE_AUTH_TOKEN (local.db by default).
// Exit code 1 only if nothing at all could be checked (so GitHub Actions flags a dead run).
import { createDb } from '../src/db';
import { PoliteClient } from '../src/lib/polite-client';
import { runScrape } from '../src/lib/scrape';
import { isStoreId } from '../src/lib/stores';
import { buildMessages, computeAlerts, deliverAlerts, pendingAlerts, queueAlerts } from '../src/lib/alert-run';
import { sendTelegram } from '../src/lib/telegram';

if (process.env.CI && !process.env.DATABASE_URL) {
  // Without this, a missing secret would silently use a throwaway local.db on the runner.
  console.error('DATABASE_URL is not set (add it as a repository secret).');
  process.exit(1);
}
const { db, client } = createDb();
const started = Date.now();
const trigger = process.env.GITHUB_EVENT_NAME ?? process.env.SCRAPE_TRIGGER ?? 'manual';
// SKIP_STORES=revoltijo in GitHub Actions: El Revoltijo refuses datacenter IPs, so it is checked
// from the owner's own computer instead (see scripts/local-scrape.sh). Never retried from here.
const skipList = (process.env.SKIP_STORES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const unknownStores = skipList.filter((s) => !isStoreId(s));
if (unknownStores.length) {
  console.error(`SKIP_STORES has unknown stores: ${unknownStores.join(', ')}`);
  process.exit(1);
}
const skipStores = skipList.filter(isStoreId);
if (skipStores.length) console.log(`skipping stores: ${skipStores.join(', ')}`);
try {
  const s = await runScrape({ db, client: new PoliteClient(), trigger, skipStores, log: (l) => console.log(l) });
  console.log(
    `\n${s.checkedOn}: ${s.ok} ok, ${s.failed} failed ${JSON.stringify(s.byError)}, ${s.skipped} already ok today, ` +
      `${s.active} active, in ${Math.round((Date.now() - started) / 1000)} s`,
  );
  if (s.active === 0) console.warn('WARNING: no active listings (empty database or wrong DATABASE_URL?)');

  // Alerts: computed from the history, queued in the outbox (dedupe), sent as a digest.
  // Unsent alerts of the last days (Telegram down, crash) are retried here too.
  const queued = await queueAlerts(db, s.checkedOn, await computeAlerts(db, s.checkedOn));
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    const preview = buildMessages(s.checkedOn, await pendingAlerts(db, s.checkedOn));
    console.log(`alerts: ${queued} new; dry run (TELEGRAM_* not set)${preview.map((m) => `\n${m.text}`).join('\n')}`);
  } else {
    try {
      const r = await deliverAlerts(db, s.checkedOn, (text) => sendTelegram({ token, chatId, text }));
      console.log(`alerts: ${queued} new, ${r.sent} sent`);
    } catch (e) {
      console.error(`alerts: NOT all sent (${(e as Error).message}); the rest stays pending for the next run`);
      process.exitCode = 1;
    }
  }
} finally {
  client.close();
}
