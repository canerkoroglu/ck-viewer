import { BLOCK, I8Rows } from '../simd'

/**
 * In-memory exact-search index over L2-normalised embeddings (AI_ARCHITECTURE §5). Rows are stored as int8 with a
 * per-row scale (¼ of float32 memory: 100k × 768 ≈ 77 MB); a dot product with a float32 query is exact up to the
 * quantisation step (|error| < 1e-3 on cosine), far below ranking-relevant differences.
 */

export interface Hit {
  id: number
  score: number
}

export class VectorIndex {
  private ids = new Int32Array(1024)
  private scales = new Float32Array(1024)
  private rows: I8Rows
  private pos = new Map<number, number>()
  private n = 0

  constructor(readonly dim: number) {
    this.rows = new I8Rows(dim)
    this.rows.reserve(1024)
  }

  get size(): number {
    return this.n
  }

  has(id: number): boolean {
    return this.pos.has(id)
  }

  private grow(): void {
    const cap = this.ids.length * 2
    const ids = new Int32Array(cap)
    ids.set(this.ids)
    const scales = new Float32Array(cap)
    scales.set(this.scales)
    this.ids = ids
    this.scales = scales
    this.rows.reserve(cap)
  }

  upsert(id: number, vec: Float32Array): void {
    if (vec.length !== this.dim) throw new Error(`dimension ${vec.length} ≠ ${this.dim}`)
    let i = this.pos.get(id)
    if (i === undefined) {
      if (this.n === this.ids.length) this.grow()
      i = this.n++
      this.pos.set(id, i)
      this.ids[i] = id
    }
    let max = 0
    for (let k = 0; k < vec.length; k++) max = Math.max(max, Math.abs(vec[k]))
    const scale = max > 0 ? max / 127 : 1
    const row = this.rows.row(i)
    // Rounds like Math.round (the value is within ±127), five times faster.
    for (let k = 0; k < row.length; k++) row[k] = ((vec[k] / scale + 128.5) | 0) - 128
    this.scales[i] = scale
  }

  remove(id: number): void {
    const i = this.pos.get(id)
    if (i === undefined) return
    const last = this.n - 1
    if (i !== last) {
      const lastId = this.ids[last]
      this.ids[i] = lastId
      this.scales[i] = this.scales[last]
      this.rows.row(i).set(this.rows.row(last))
      this.pos.set(lastId, i)
    }
    this.pos.delete(id)
    this.n--
  }

  /** Dequantised row (approximate original vector), or null. */
  vector(id: number): Float32Array | null {
    const i = this.pos.get(id)
    if (i === undefined) return null
    const s = this.scales[i]
    return Float32Array.from(this.rows.row(i), (x) => x * s)
  }

  /** Every row with score ≥ minScore, best first, at most `limit`. */
  search(q: Float32Array, limit: number, minScore: number): Hit[] {
    const hits: Hit[] = []
    for (let from = 0; from < this.n; from += BLOCK) {
      const dots = this.rows.dots(q, from, Math.min(BLOCK, this.n - from))
      for (let k = 0; k < dots.length; k++) {
        const s = dots[k] * this.scales[from + k]
        if (s >= minScore) hits.push({ id: this.ids[from + k], score: s })
      }
    }
    hits.sort((a, b) => b.score - a.score || a.id - b.id)
    if (hits.length > limit) hits.length = limit
    return hits
  }

  /**
   * Near-duplicate candidate pairs among `items` sorted by capture time: each photo is compared with the next
   * photos within `windowMs` (at most `maxNeighbors` of them), so cost is O(n · maxNeighbors · dim).
   */
  nearPairs(items: { id: number; t: number }[], windowMs: number, maxNeighbors: number, threshold: number): [number, number, number][] {
    const out: [number, number, number][] = []
    const idx: number[] = []
    const ts: number[] = []
    for (const it of items) {
      const i = this.pos.get(it.id)
      if (i === undefined) continue
      idx.push(i)
      ts.push(it.t)
    }
    const near: number[] = []
    for (let a = 0; a < idx.length; a++) {
      const ia = idx[a]
      const end = Math.min(idx.length, a + 1 + Math.min(maxNeighbors, BLOCK))
      near.length = 0
      for (let b = a + 1; b < end && ts[b] - ts[a] <= windowMs; b++) near.push(idx[b])
      const dots = this.rows.dotsOf(ia, near, near.length)
      for (let k = 0; k < near.length; k++) {
        const s = dots[k] * this.scales[ia] * this.scales[near[k]]
        if (s >= threshold) out.push([this.ids[ia], this.ids[near[k]], s])
      }
    }
    return out
  }
}

/** Normalised mean of vectors (centroid query for "similar to selection"). */
export function centroid(vecs: Float32Array[]): Float32Array | null {
  if (!vecs.length) return null
  const out = new Float32Array(vecs[0].length)
  for (const v of vecs) for (let k = 0; k < out.length; k++) out[k] += v[k]
  let s = 0
  for (let k = 0; k < out.length; k++) s += out[k] * out[k]
  const n = Math.sqrt(s)
  if (n === 0) return null
  for (let k = 0; k < out.length; k++) out[k] /= n
  return out
}
