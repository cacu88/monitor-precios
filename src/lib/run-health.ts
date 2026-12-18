import type { ScrapeSummary } from './scrape';

/**
 * Why a daily run read nothing at all, or null when it did its job. One store failing is not this:
 * the per-listing "failing" alert covers it.
 */
export function deadRunReason(s: Pick<ScrapeSummary, 'active' | 'ok' | 'failed' | 'skipped' | 'byError'>): string | null {
  if (s.active === 0) return 'no hay publicaciones activas';
  if (s.ok > 0 || s.skipped > 0 || s.failed === 0) return null;
  const errors = Object.entries(s.byError).map(([error, n]) => `${error}: ${n}`);
  return `no se pudo leer ningún precio (${errors.join(', ')})`;
}
