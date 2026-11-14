/**
 * Pure date math for memories (wall-clock "local as UTC" ms, the taken_local convention). Unit-tested in
 * tests/memories.test.ts: leap days, year wrap, ±N day windows.
 */

export const DAY_MS = 86_400_000

export interface Ymd {
  y: number
  /** 1–12 */
  m: number
  d: number
}

export function parseDay(s: string): Ymd {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) throw new Error(`Bad date ${s}`)
  return { y: +m[1], m: +m[2], d: +m[3] }
}

export const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0

/** Start of `today`'s month-day in year `y` (Feb 29 falls back to Feb 28 in common years). */
export function anniversary(today: Ymd, y: number): number {
  const d = today.m === 2 && today.d === 29 && !isLeap(y) ? 28 : today.d
  return Date.UTC(y, today.m - 1, d)
}

/** [start, end) covering the anniversary day in year `y` ± `radius` days (crosses month/year bounds naturally). */
export function onThisDayWindow(today: Ymd, y: number, radius = 1): [number, number] {
  const c = anniversary(today, y)
  return [c - radius * DAY_MS, c + (radius + 1) * DAY_MS]
}

/** [start, end) of `today`'s calendar month in year `y`. */
export function monthWindow(today: Ymd, y: number): [number, number] {
  return [Date.UTC(y, today.m - 1, 1), Date.UTC(y, today.m, 1)]
}

/** The 365 days ending with (and including) `today`. */
export function lastYearWindow(today: Ymd): [number, number] {
  const end = Date.UTC(today.y, today.m - 1, today.d + 1)
  return [end - 365 * DAY_MS, end]
}

/**
 * Previous years whose on-this-day window may hold photos, newest first. `minTaken`/`maxTaken` bound the
 * library; windows reaching into another calendar year (Jan 1 / Dec 31) are still keyed by the anniversary year.
 */
export function candidateYears(today: Ymd, minTaken: number, maxTaken: number, maxYears = 100): number[] {
  const out: number[] = []
  // One year earlier than the oldest photo: a Dec 31 anniversary window reaches Jan 1 of the next year.
  const lo = Math.max(new Date(minTaken).getUTCFullYear() - 1, today.y - maxYears)
  for (let y = today.y - 1; y >= lo; y--) {
    const [a, b] = onThisDayWindow(today, y)
    const [ma, mb] = monthWindow(today, y)
    if (Math.min(a, ma) > maxTaken || Math.max(b, mb) <= minTaken) continue
    out.push(y)
  }
  return out
}
