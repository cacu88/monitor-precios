// The admin's "check now" as a series of short requests, so no single one outlives the server's
// time limit and the owner sees it advance. No server imports: it runs in the browser.

export type Batch = { since: string; ok: number; failed: number; skipped: number; remaining: number };
export type Totals = { ok: number; failed: number; skipped: number; remaining: number };

/** Pause between batches: the stores keep their breathing room even if another server takes the next one. */
export const BATCH_PAUSE_MS = 2000;

export async function runBatches(
  request: (since: string | null) => Promise<Batch>,
  progress: (done: number, total: number) => void,
  wait: () => Promise<unknown> = () => new Promise((r) => setTimeout(r, BATCH_PAUSE_MS)),
): Promise<Totals> {
  const first = await request(null);
  const totals: Totals = { ok: first.ok, failed: first.failed, skipped: first.skipped, remaining: first.remaining };
  const total = first.ok + first.failed + first.remaining;
  progress(total - totals.remaining, total);
  while (totals.remaining > 0) {
    await wait();
    const b = await request(first.since);
    totals.ok += b.ok;
    totals.failed += b.failed;
    const stuck = b.remaining >= totals.remaining; // nothing advanced (e.g. results can't be saved): don't loop
    totals.remaining = b.remaining;
    progress(total - totals.remaining, total);
    if (stuck) break;
  }
  return totals;
}

/** Where to go when the run ends, or what to tell the owner if it stopped with work left. */
export function runOutcome(t: Totals, path: string): { url: string } | { message: string } {
  if (t.remaining > 0) return { message: `La revisión se interrumpió: quedan ${t.remaining} sin revisar.` };
  return { url: `${path}?revisado=${t.ok}-${t.failed}-${t.skipped}` };
}
