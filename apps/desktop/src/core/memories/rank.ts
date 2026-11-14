import type { MemoryCoverDTO } from '@shared/contract/memories'
import { DAY_MS } from './dates'

/** Pure ranking for memories: cover collage choice and people highlights. Unit-tested in tests/memories.test.ts. */

export interface CoverCandidate {
  id: number
  tv: number
  /** taken_local */
  t: number
  rating: number
  pick: boolean
  favorite: boolean
  /** Laplacian variance (higher = sharper); null = not analysed yet. */
  blur: number | null
}

/** Picks beat favorites beat stars; sharpness breaks ties (log scale, capped below one star so it never outranks one). */
export function coverScore(c: CoverCandidate): number {
  const sharp = c.blur === null ? 0.3 : Math.min(0.9, Math.log10(1 + Math.max(0, c.blur)) / 3)
  return (c.pick ? 8 : 0) + (c.favorite ? 4 : 0) + c.rating + sharp
}

/**
 * Up to `n` covers, best first, preferring shots at least `gapMs` apart so a burst doesn't fill the collage;
 * remaining slots fall back to the next best shots.
 */
export function pickCovers(cands: CoverCandidate[], n = 4, gapMs = 10 * 60_000): MemoryCoverDTO[] {
  const ranked = cands.map((c) => ({ c, s: coverScore(c) })).sort((a, b) => b.s - a.s || a.c.t - b.c.t || a.c.id - b.c.id)
  const out: CoverCandidate[] = []
  for (const { c } of ranked) {
    if (out.length >= n) break
    if (out.every((o) => Math.abs(o.t - c.t) >= gapMs)) out.push(c)
  }
  for (const { c } of ranked) {
    if (out.length >= n) break
    if (!out.includes(c)) out.push(c)
  }
  return out.map((c) => ({ id: c.id, tv: c.tv }))
}

export interface PersonActivity {
  id: number
  name: string
  /** Photos of the person in the window. */
  count: number
  /** Newest taken_local of the person in the window. */
  last: number
}

/** People highlights: many recent photos, decayed by how long ago the newest one is (90-day half-weight). */
export function rankPeople(rows: PersonActivity[], windowEnd: number, limit = 6): PersonActivity[] {
  const score = (r: PersonActivity) => r.count / (1 + Math.max(0, windowEnd - r.last) / (90 * DAY_MS))
  return [...rows].sort((a, b) => score(b) - score(a) || b.last - a.last || a.name.localeCompare(b.name)).slice(0, limit)
}
