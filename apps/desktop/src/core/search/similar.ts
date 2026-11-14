import { hamming } from '../dupes/hamming'
import { rgbDist } from '../dupes/detect'

/**
 * Find Similar without embeddings: dHash Hamming distance (structure) blended with mean-colour distance.
 * score = 1 − 0.75·(bits/64) − 0.25·(rgb distance/441.7); identical images score 1, unrelated ones ≈ 0.55–0.7.
 * With several reference photos each candidate takes its best score against any of them.
 */

export interface VisualRow {
  id: number
  hi: number
  lo: number
  rgb: number | null
}

const RGB_MAX = Math.sqrt(3 * 255 * 255)

export function rankVisual(refs: VisualRow[], rows: VisualRow[], minScore: number, limit: number): { ids: number[]; scores: number[] } {
  const hits: { id: number; s: number }[] = []
  for (const r of rows) {
    let best = -Infinity
    for (const q of refs) {
      const colour = q.rgb === null || r.rgb === null ? RGB_MAX / 4 : rgbDist(q.rgb, r.rgb)
      const s = 1 - 0.75 * (hamming(q.hi, q.lo, r.hi, r.lo) / 64) - 0.25 * (colour / RGB_MAX)
      if (s > best) best = s
    }
    if (best >= minScore) hits.push({ id: r.id, s: best })
  }
  hits.sort((a, b) => b.s - a.s || a.id - b.id)
  if (hits.length > limit) hits.length = limit
  return { ids: hits.map((h) => h.id), scores: hits.map((h) => h.s) }
}
