import type { APIRoute } from 'astro';
import { getDb } from '../../db';
import { todayInMontevideo } from '../../lib/dates';
import { comparisonRows, csvResponse } from '../../lib/export';
import { loadDashboard } from '../../lib/queries';

// Public, like the page it mirrors. No cookies: the same file for a person, a spreadsheet or a script.
export const GET: APIRoute = async ({ url }) => {
  const today = todayInMontevideo();
  return csvResponse(comparisonRows(await loadDashboard(getDb(), today)), url, `comparacion-${today}.csv`);
};
