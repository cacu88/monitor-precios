import { describe, expect, test } from 'bun:test';
import { deadRunReason } from '../src/lib/run-health';

const run = (s: Partial<Parameters<typeof deadRunReason>[0]>) =>
  deadRunReason({ active: 3, ok: 0, failed: 0, skipped: 0, byError: {}, ...s });

describe('deadRunReason', () => {
  test('nothing read', () => {
    expect(run({ failed: 3, byError: { blocked: 2, parse: 1 } })).toBe('no se pudo leer ningún precio (blocked: 2, parse: 1)');
  });
  test('nothing to read at all', () => {
    expect(run({ active: 0 })).toBe('no hay publicaciones activas');
  });
  test('partial failures and already-checked days are fine', () => {
    expect(run({ ok: 1, failed: 2 })).toBeNull();
    expect(run({ skipped: 3 })).toBeNull();
    expect(run({ skipped: 2, failed: 1 })).toBeNull();
  });
});
