/**
 * In-memory exact-search index over L2-normalised embeddings (AI_ARCHITECTURE §5). Rows are stored as int8 with a
 * per-row scale (¼ of float32 memory: 100k × 768 ≈ 77 MB); a dot product with a float32 query is exact up to the
 * quantisation step (|error| < 1e-3 on cosine), far below ranking-relevant differences. Pure TypeScript.
 */

export interface Hit {
  id: number
  score: number
}

export class VectorIndex {
  private ids = new Int32Array(1024)
  private scales = new Float32Array(1024)
  private rows: Int8Array
  private pos = new Map<number, number>()
  private n = 0

  constructor(readonly dim: number) {
    this.rows = new Int8Array(1024 * dim)
  }

  get size(): number {
    return this.n
  }

  has(id: number): boolean {
    return this.pos.has(id)
  }

  allIds(): number[] {
    return Array.from(this.ids.subarray(0, this.n))
  }

  private grow(): void {
    const cap = this.ids.length * 2
    const ids = new Int32Array(cap)
    ids.set(this.ids)
    const scales = new Float32Array(cap)
    scales.set(this.scales)
    const rows = new Int8Array(cap * this.dim)
    rows.set(this.rows)
    this.ids = ids
    this.scales = scales
    this.rows = rows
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
    for (let k = 0; k < this.dim; k++) max = Math.max(max, Math.abs(vec[k]))
    const scale = max > 0 ? max / 127 : 1
    const o = i * this.dim
    for (let k = 0; k < this.dim; k++) this.rows[o + k] = Math.round(vec[k] / scale)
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
      this.rows.copyWithin(i * this.dim, last * this.dim, (last + 1) * this.dim)
      this.pos.set(lastId, i)
    }
    this.pos.delete(id)
    this.n--
  }

  /** Dequantised row (approximate original vector), or null. */
  vector(id: number): Float32Array | null {
    const i = this.pos.get(id)
    if (i === undefined) return null
    const out = new Float32Array(this.dim)
    const o = i * this.dim
    const s = this.scales[i]
    for (let k = 0; k < this.dim; k++) out[k] = this.rows[o + k] * s
    return out
  }

  private dotRow(i: number, q: Float32Array): number {
    const o = i * this.dim
    const r = this.rows
    let s = 0
    for (let k = 0; k < this.dim; k++) s += r[o + k] * q[k]
    return s * this.scales[i]
  }

  /** Cosine between two indexed rows (both normalised), or null when either is missing. */
  pairScore(a: number, b: number): number | null {
    const ia = this.pos.get(a)
    const ib = this.pos.get(b)
    if (ia === undefined || ib === undefined) return null
    const oa = ia * this.dim
    const ob = ib * this.dim
    let s = 0
    for (let k = 0; k < this.dim; k++) s += this.rows[oa + k] * this.rows[ob + k]
    return s * this.scales[ia] * this.scales[ib]
  }

  /** Every row with score ≥ minScore, best first, at most `limit`. */
  search(q: Float32Array, limit: number, minScore: number): Hit[] {
    const hits: Hit[] = []
    for (let i = 0; i < this.n; i++) {
      const s = this.dotRow(i, q)
      if (s >= minScore) hits.push({ id: this.ids[i], score: s })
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
    for (let a = 0; a < idx.length; a++) {
      const ia = idx[a]
      const oa = ia * this.dim
      const end = Math.min(idx.length, a + 1 + maxNeighbors)
      for (let b = a + 1; b < end; b++) {
        if (ts[b] - ts[a] > windowMs) break
        const ib = idx[b]
        const ob = ib * this.dim
        let s = 0
        for (let k = 0; k < this.dim; k++) s += this.rows[oa + k] * this.rows[ob + k]
        s *= this.scales[ia] * this.scales[ib]
        if (s >= threshold) out.push([this.ids[ia], this.ids[ib], s])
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
