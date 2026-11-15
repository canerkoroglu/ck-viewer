/** Pure calendar-day helpers of the "For You" screen. */

/** Renderer-local calendar date (YYYY-MM-DD): Core compares it with wall-clock taken dates. */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

/** Local midnight of a YYYY-MM-DD day (inverse of {@link localToday}). */
export function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d)
}
