import type { Candidate } from '../../ai/faces/cluster'
import { MARGIN, MIN_CONFIRMED_FOR_AUTO } from './state'

/**
 * Pure decision logic of recognition and clustering (AI_ARCHITECTURE §3.4–3.5): no catalog or AI-process access,
 * so it is unit-testable. The I/O that feeds and applies it lives in recognize.ts.
 */

export interface Decision {
  assignment: 'none' | 'suggested' | 'auto'
  personId: number | null
  suggestedId: number | null
  score: number | null
}

/**
 * Decision step: margin rule, rejections, ≥ N confirmed faces for auto, and the same-photo constraint
 * (greedy one-person-per-photo assignment by descending score).
 */
export function decide(
  faces: { id: number; photoId: number; cands: Candidate[] }[],
  t: { auto: number; suggest: number },
  rejected: (faceId: number, personId: number) => boolean,
  confirmedCount: (personId: number) => number,
  blocked: (photoId: number) => Set<number>
): Map<number, Decision> {
  const out = new Map<number, Decision>()
  const byPhoto = new Map<number, typeof faces>()
  for (const f of faces) (byPhoto.get(f.photoId) ?? byPhoto.set(f.photoId, []).get(f.photoId)!).push(f)
  for (const [photoId, list] of byPhoto) {
    const used = new Set(blocked(photoId))
    const allowed = new Map(list.map((f) => [f.id, f.cands.filter((c) => !rejected(f.id, c.personId))]))
    const pairs: { f: number; c: Candidate }[] = []
    for (const f of list) for (const c of allowed.get(f.id)!) pairs.push({ f: f.id, c })
    pairs.sort((a, b) => b.c.score - a.c.score || a.f - b.f || a.c.personId - b.c.personId)
    const chosen = new Map<number, Candidate>()
    for (const p of pairs) {
      if (chosen.has(p.f) || used.has(p.c.personId)) continue
      chosen.set(p.f, p.c)
      used.add(p.c.personId)
    }
    for (const f of list) {
      const best = chosen.get(f.id)
      if (!best || best.score < t.suggest) {
        out.set(f.id, { assignment: 'none', personId: null, suggestedId: null, score: null })
        continue
      }
      const second = allowed.get(f.id)!.find((c) => c.personId !== best.personId)?.score ?? -1
      const auto = best.score >= t.auto && best.score - second >= MARGIN && confirmedCount(best.personId) >= MIN_CONFIRMED_FOR_AUTO
      out.set(
        f.id,
        auto
          ? { assignment: 'auto', personId: best.personId, suggestedId: null, score: best.score }
          : { assignment: 'suggested', personId: null, suggestedId: best.personId, score: best.score }
      )
    }
  }
  return out
}

/** Stable cluster ids: maps each new cluster to the old one it overlaps ≥ 50% with (greedy, deterministic), else null. */
export function mapClusters(oldOf: Map<number, number | null>, clusters: number[][]): (number | null)[] {
  const oldSize = new Map<number, number>()
  for (const c of oldOf.values()) if (c) oldSize.set(c, (oldSize.get(c) ?? 0) + 1)
  const pairs: { n: number; old: number; overlap: number }[] = []
  clusters.forEach((members, n) => {
    const counts = new Map<number, number>()
    for (const f of members) {
      const o = oldOf.get(f)
      if (o) counts.set(o, (counts.get(o) ?? 0) + 1)
    }
    for (const [old, overlap] of counts) if (overlap * 2 >= Math.min(members.length, oldSize.get(old)!)) pairs.push({ n, old, overlap })
  })
  pairs.sort((a, b) => b.overlap - a.overlap || a.old - b.old || a.n - b.n)
  const out: (number | null)[] = clusters.map(() => null)
  const taken = new Set<number>()
  for (const p of pairs) {
    if (out[p.n] !== null || taken.has(p.old)) continue
    out[p.n] = p.old
    taken.add(p.old)
  }
  return out
}
