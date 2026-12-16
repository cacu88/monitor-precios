/** Calendar date (YYYY-MM-DD) in Montevideo. Never use toISOString() for "today". */
export function todayInMontevideo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Montevideo' }).format(now);
}

/** Whole days from a to b (YYYY-MM-DD strings). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000);
}
