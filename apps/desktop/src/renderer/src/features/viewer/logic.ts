import { getLocale, t } from '@shared/i18n'
/**
 * Pure helpers for the browsing UX (timeline layout, scrubber ticks, fuzzy matching, slideshow order,
 * video shuttle). No DOM or React here so they are unit-tested in Node (tests/ui-*.test.ts).
 */

export interface Bucket {
  /** 'YYYY', 'YYYY-MM', 'YYYY-MM-DD' or 'unknown' */
  key: string
  start: number
  count: number
}

export type Density = 'day' | 'month' | 'year'

export interface TimelineRow {
  kind: 'major' | 'minor' | 'tiles'
  /** Bucket key (major rows: the major key, e.g. 'YYYY-MM' above day buckets). */
  key: string
  top: number
  height: number
  bucket: number
  /** Tile rows: first query index and number of tiles. */
  start: number
  count: number
}

export interface TimelineLayout {
  rows: TimelineRow[]
  /** Top offset of each bucket's first row (its major header if it opens one). */
  bucketTops: number[]
  height: number
}

export const MAJOR_H = 44
export const MINOR_H = 30

/** Group key above a bucket: month for day buckets, year for month buckets, none for year buckets. */
export function majorKeyOf(key: string, density: Density): string | null {
  if (key === 'unknown' || density === 'year') return null
  return density === 'day' ? key.slice(0, 7) : key.slice(0, 4)
}

export function buildTimeline(buckets: Bucket[], density: Density, cols: number, cell: number, gap: number, pad = 10): TimelineLayout {
  const rows: TimelineRow[] = []
  const bucketTops: number[] = []
  const c = Math.max(1, cols)
  let y = pad
  let lastMajor: string | null = null
  buckets.forEach((b, bi) => {
    bucketTops.push(y)
    const major = majorKeyOf(b.key, density)
    if (major !== null && major !== lastMajor) {
      rows.push({ kind: 'major', key: major, top: y, height: MAJOR_H, bucket: bi, start: b.start, count: 0 })
      y += MAJOR_H
    }
    lastMajor = major
    rows.push({ kind: 'minor', key: b.key, top: y, height: MINOR_H, bucket: bi, start: b.start, count: b.count })
    y += MINOR_H
    for (let i = 0; i < b.count; i += c) {
      const n = Math.min(c, b.count - i)
      rows.push({ kind: 'tiles', key: b.key, top: y, height: cell + gap, bucket: bi, start: b.start + i, count: n })
      y += cell + gap
    }
  })
  return { rows, bucketTops, height: y + pad }
}

/** Index of the last element whose value is ≤ x (0 when x precedes everything). */
export function lastAtOrBefore(sorted: ArrayLike<number>, x: number): number {
  let lo = 0
  let hi = sorted.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] <= x) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/** Row index displaying a query index (its tile row), or -1. */
export function rowOfIndex(rows: TimelineRow[], index: number): number {
  let lo = 0
  let hi = rows.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = rows[mid]
    const start = r.kind === 'tiles' ? r.start : r.start - 0.5
    if (start <= index) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (ans < 0) return -1
  const r = rows[ans]
  return r.kind === 'tiles' && index < r.start + r.count ? ans : -1
}

export interface ScrubTick {
  label: string
  /** Position on the scrubber track (px). */
  y: number
  /** Scroll offset in the content (px). */
  offset: number
}

/**
 * Year labels and month marks for the right-edge scrubber. Labels closer than `minGap` px are dropped so the
 * track stays legible for decades of photos; month marks are thinned to at least 3 px apart.
 */
export function scrubberTicks(
  buckets: Bucket[],
  bucketTops: number[],
  contentHeight: number,
  trackHeight: number,
  minGap = 16
): { years: ScrubTick[]; months: ScrubTick[] } {
  const years: ScrubTick[] = []
  const months: ScrubTick[] = []
  if (!buckets.length || contentHeight <= 0 || trackHeight <= 0) return { years, months }
  const scale = trackHeight / contentHeight
  let lastYear = ''
  let lastYearY = -Infinity
  let lastMonth = ''
  let lastMonthY = -Infinity
  buckets.forEach((b, i) => {
    const offset = bucketTops[i] ?? 0
    const y = offset * scale
    const year = b.key === 'unknown' ? '' : b.key.slice(0, 4)
    if (year && year !== lastYear) {
      lastYear = year
      if (y - lastYearY >= minGap) {
        years.push({ label: year, y, offset })
        lastYearY = y
      }
    }
    const month = b.key !== 'unknown' && b.key.length >= 7 ? b.key.slice(0, 7) : ''
    if (month && month !== lastMonth) {
      lastMonth = month
      if (y - lastMonthY >= 3) {
        months.push({ label: month, y, offset })
        lastMonthY = y
      }
    }
  })
  return { years, months }
}

/** Human label for a bucket key. Dates are wall-clock (stored as UTC). */
export function bucketLabel(key: string, kind: 'major' | 'minor', density: Density, locale: string = getLocale()): string {
  if (key === 'unknown') return t('viewer.timeline.noDate')
  const [y, m, d] = key.split('-').map(Number)
  if (key.length === 4) return String(y)
  const date = new Date(Date.UTC(y, (m || 1) - 1, d || 1))
  if (key.length === 7) return date.toLocaleString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return date.toLocaleString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(kind === 'minor' && density === 'day' ? {} : { year: 'numeric' }),
    timeZone: 'UTC'
  })
}

export interface FuzzyMatch {
  score: number
  /** Matched character positions in the text (for highlighting). */
  positions: number[]
}

/**
 * Subsequence fuzzy match (case-insensitive). Rewards consecutive runs, word starts and prefix matches;
 * penalises gaps. Returns null when `query` is not a subsequence of `text`.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase()
  if (!q) return { score: 0, positions: [] }
  const hay = text.toLowerCase()
  const positions: number[] = []
  let score = 0
  let ti = 0
  let prev = -2
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]
    if (ch === ' ') continue
    // Prefer a word-start occurrence ahead if one exists before the next plain occurrence's run breaks.
    let found = -1
    for (let k = ti; k < hay.length; k++) {
      if (hay[k] !== ch) continue
      if (found < 0) found = k
      if (k === prev + 1) {
        found = k
        break
      }
      if (k === 0 || /[\s\-_/.()]/.test(hay[k - 1])) {
        found = k
        break
      }
    }
    if (found < 0) return null
    if (found === prev + 1) score += 6
    else if (found === 0 || /[\s\-_/.()]/.test(hay[found - 1])) score += 8
    else score += 1
    if (prev >= 0 && found > prev + 1) score -= Math.min(3, found - prev - 1) * 0.5
    positions.push(found)
    prev = found
    ti = found + 1
  }
  if (hay.startsWith(q)) score += 10
  score -= hay.length * 0.01
  return { score, positions }
}

/** Rank items by fuzzy match of `text(item)`; empty query keeps the input order. */
export function fuzzyFilter<T>(items: T[], query: string, text: (item: T) => string, limit = 200): { item: T; match: FuzzyMatch }[] {
  if (!query.trim()) return items.slice(0, limit).map((item) => ({ item, match: { score: 0, positions: [] } }))
  const out: { item: T; match: FuzzyMatch; i: number }[] = []
  items.forEach((item, i) => {
    const match = fuzzyMatch(query, text(item))
    if (match) out.push({ item, match, i })
  })
  out.sort((a, b) => b.match.score - a.match.score || a.i - b.i)
  return out.slice(0, limit).map(({ item, match }) => ({ item, match }))
}

/** Deterministic permutation of 0..n-1 (Fisher–Yates with a seeded PRNG); `first` is moved to the front. */
export function shuffledOrder(n: number, seed: number, first?: number): Int32Array {
  const a = new Int32Array(n)
  for (let i = 0; i < n; i++) a[i] = i
  let s = seed >>> 0 || 1
  const rnd = () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0
    let x = s
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const tmp = a[i]
    a[i] = a[j]
    a[j] = tmp
  }
  if (first !== undefined && first >= 0 && first < n) {
    const at = a.indexOf(first)
    if (at > 0) {
      a[at] = a[0]
      a[0] = first
    }
  }
  return a
}

/** Next slideshow position, or null at the end without loop. */
export function nextPosition(pos: number, delta: number, n: number, loop: boolean): number | null {
  if (n <= 0) return null
  const p = pos + delta
  if (p >= 0 && p < n) return p
  if (!loop) return null
  return ((p % n) + n) % n
}

/**
 * J/K/L shuttle (NLE convention). Rate > 0 plays forward, < 0 plays backward, 0 pauses.
 * Pressing L while playing forward doubles speed (up to 8×), J likewise backward; K stops.
 */
export function shuttle(rate: number, key: 'j' | 'k' | 'l'): number {
  if (key === 'k') return 0
  if (key === 'l') return rate > 0 ? Math.min(8, rate * 2) : 1
  return rate < 0 ? Math.max(-8, rate * 2) : -1
}

export type InfoMode = 'none' | 'basic' | 'exif'
export const nextInfoMode = (m: InfoMode): InfoMode => (m === 'none' ? 'basic' : m === 'basic' ? 'exif' : 'none')

/** Zoom steps for Mod+= / Mod+- (5 %–1600 %, UI_UX §4.4). */
const ZOOM_STEPS = [0.05, 0.1, 0.125, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 6, 8, 12, 16]
export function zoomStep(scale: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((z) => z > scale * 1.001) ?? 16
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < scale * 0.999) return ZOOM_STEPS[i]
  return 0.05
}

/** Compare-view grid shape for 2–4 panes. */
export const compareGrid = (n: number): { cols: number; rows: number } =>
  n <= 2 ? { cols: n, rows: 1 } : n === 3 ? { cols: 3, rows: 1 } : { cols: 2, rows: 2 }

/** Viewer / Quick Look position label: "3 / 12 selected" while stepping through a selection, else "41 / 980". */
export function stepCounter(steps: { active: boolean; ordinal: number; count: number }, focusIndex: number, total: number): string {
  if (!steps.active) return `${focusIndex + 1} / ${total}`
  return steps.ordinal ? `${steps.ordinal} / ${steps.count} selected` : `${steps.count} selected`
}
