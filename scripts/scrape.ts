// Daily job: `bun run scrape`. Uses DATABASE_URL / DATABASE_AUTH_TOKEN (local.db by default).
// Exit code 1 only if nothing at all could be checked (so GitHub Actions flags a dead run).
import { createDb } from '../src/db';
import { PoliteClient } from '../src/lib/polite-client';
import { runScrape } from '../src/lib/scrape';

if (process.env.CI && !process.env.DATABASE_URL) {
  // Without this, a missing secret would silently use a throwaway local.db on the runner.
  console.error('DATABASE_URL is not set (add it as a repository secret).');
  process.exit(1);
}
const { db, client } = createDb();
const started = Date.now();
const trigger = process.env.GITHUB_EVENT_NAME ?? 'manual';
try {
  const s = await runScrape({ db, client: new PoliteClient(), trigger, log: (l) => console.log(l) });
  console.log(
    `\n${s.checkedOn}: ${s.ok} ok, ${s.failed} failed ${JSON.stringify(s.byError)}, ${s.skipped} already ok today, ` +
      `${s.active} active, in ${Math.round((Date.now() - started) / 1000)} s`,
  );
  if (s.active === 0) console.warn('WARNING: no active listings (empty database or wrong DATABASE_URL?)');
  // Red in GitHub Actions only when nothing could be checked at all.
  if ((s.ok === 0 && s.failed > 0) || s.active === 0) process.exitCode = 1;
} finally {
  client.close();
}
