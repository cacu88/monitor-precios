import { expect, test } from 'bun:test';
import { runBatches, runOutcome, type Batch } from '../src/lib/check-batches';

const run = async (batches: Partial<Batch>[]) => {
  const asked: (string | null)[] = [];
  const seen: [number, number][] = [];
  let i = 0;
  const totals = await runBatches(
    async (since) => {
      asked.push(since);
      return { since: 'T0', ok: 0, failed: 0, skipped: 0, remaining: 0, ...batches[i++] };
    },
    (done, total) => seen.push([done, total]),
    async () => {},
  );
  return { totals, asked, seen };
};

test('asks until nothing is left, adding up and keeping the first start instant', async () => {
  const r = await run([{ ok: 8, skipped: 3, remaining: 10 }, { ok: 7, failed: 1, skipped: 11, remaining: 2 }, { ok: 2, skipped: 18 }]);
  expect(r.totals).toEqual({ ok: 17, failed: 1, skipped: 3, remaining: 0 });
  expect(r.asked).toEqual([null, 'T0', 'T0']);
  expect(r.seen).toEqual([[8, 18], [16, 18], [18, 18]]);
});

test('stops when a batch does not advance', async () => {
  const r = await run([{ ok: 1, remaining: 5 }, { failed: 1, remaining: 5 }]);
  expect(r.asked).toHaveLength(2);
  expect(r.totals.remaining).toBe(5);
});

test('a run with work left is not presented as finished', () => {
  expect(runOutcome({ ok: 3, failed: 1, skipped: 2, remaining: 0 }, '/admin')).toEqual({ url: '/admin?revisado=3-1-2' });
  expect(runOutcome({ ok: 1, failed: 1, skipped: 0, remaining: 5 }, '/admin')).toEqual({ message: 'La revisión se interrumpió: quedan 5 sin revisar.' });
});
