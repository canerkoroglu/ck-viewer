/**
 * 64-bit perceptual hashes (dHash) as two uint32 halves, Hamming distance, and a 4×16-bit band multi-index
 * for all-pairs search within a radius (Manku et al., "Detecting near-duplicates for web crawling"): if two hashes
 * differ in ≤ r bits, at least one of the four 16-bit bands differs in ≤ ⌊r/4⌋ bits, so probing each band with
 * every mask of ≤ ⌊r/4⌋ bits finds every candidate without comparing all pairs.
 */

export function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24
}

export const hamming = (aHi: number, aLo: number, bHi: number, bLo: number): number => popcount32((aHi ^ bHi) >>> 0) + popcount32((aLo ^ bLo) >>> 0)

/** Splits a signed/unsigned 64-bit value into [hi, lo] uint32 halves. */
export function splitHash(v: bigint): [number, number] {
  const u = BigInt.asUintN(64, v)
  return [Number(u >> 32n), Number(u & 0xffffffffn)]
}

/** Masks of 16 bits with popcount ≤ r (r = 0 → [0]). */
function masks(r: number): number[] {
  const out: number[] = []
  for (let m = 0; m < 0x10000; m++) if (popcount32(m) <= r) out.push(m)
  return out
}

const band = (hi: number, lo: number, b: number): number => (b < 2 ? hi >>> (b ? 0 : 16) : lo >>> (b === 2 ? 16 : 0)) & 0xffff

export class HashIndex {
  /** Per band: bucket start offsets (65537) and item indexes grouped by band value. */
  private readonly starts: Int32Array[] = []
  private readonly items: Int32Array[] = []

  constructor(
    readonly hi: Uint32Array,
    readonly lo: Uint32Array
  ) {
    const n = hi.length
    for (let b = 0; b < 4; b++) {
      const count = new Int32Array(0x10001)
      for (let i = 0; i < n; i++) count[band(hi[i], lo[i], b) + 1]++
      for (let k = 0; k < 0x10000; k++) count[k + 1] += count[k]
      const fill = count.slice()
      const items = new Int32Array(n)
      for (let i = 0; i < n; i++) items[fill[band(hi[i], lo[i], b)]++] = i
      this.starts.push(count)
      this.items.push(items)
    }
  }

  get size(): number {
    return this.hi.length
  }

  /**
   * Every pair (i < j) with Hamming distance ≤ maxDist, reported once, as flat triples [i, j, d, …].
   * `accept(i, j, d)` can veto pairs (e.g. colour checks) before they are reported.
   */
  pairsWithin(maxDist: number, accept?: (i: number, j: number, d: number) => boolean): number[] {
    const r = Math.floor(maxDist / 4)
    const ms = masks(r)
    const out: number[] = []
    const { hi, lo } = this
    const n = hi.length
    const qb = [0, 0, 0, 0]
    for (let i = 0; i < n; i++) {
      for (let b = 0; b < 4; b++) qb[b] = band(hi[i], lo[i], b)
      for (let b = 0; b < 4; b++) {
        const starts = this.starts[b]
        const items = this.items[b]
        for (const m of ms) {
          const key = qb[b] ^ m
          for (let k = starts[key], end = starts[key + 1]; k < end; k++) {
            const j = items[k]
            if (j <= i) continue
            // Report the pair only from the first band within radius r (other bands would find it again).
            let first = true
            for (let b2 = 0; b2 < b; b2++) {
              if (popcount32((qb[b2] ^ band(hi[j], lo[j], b2)) >>> 0) <= r) {
                first = false
                break
              }
            }
            if (!first) continue
            const d = hamming(hi[i], lo[i], hi[j], lo[j])
            if (d <= maxDist && (!accept || accept(i, j, d))) out.push(i, j, d)
          }
        }
      }
    }
    return out
  }

  /** Items within maxDist of a query hash, as [index, distance] pairs (linear scan: single queries). */
  nearest(qHi: number, qLo: number, maxDist: number): [number, number][] {
    const out: [number, number][] = []
    for (let i = 0; i < this.hi.length; i++) {
      const d = hamming(qHi, qLo, this.hi[i], this.lo[i])
      if (d <= maxDist) out.push([i, d])
    }
    return out
  }
}

/** Union–find over 0..n-1 with path halving. */
export class UnionFind {
  private readonly parent: Int32Array
  constructor(n: number) {
    this.parent = new Int32Array(n)
    for (let i = 0; i < n; i++) this.parent[i] = i
  }
  find(x: number): number {
    const p = this.parent
    while (p[x] !== x) {
      p[x] = p[p[x]]
      x = p[x]
    }
    return x
  }
  union(a: number, b: number): void {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb)
  }
  /** Components with ≥ 2 members (indexes ascending). */
  groups(): number[][] {
    const m = new Map<number, number[]>()
    for (let i = 0; i < this.parent.length; i++) {
      const r = this.find(i)
      let g = m.get(r)
      if (!g) m.set(r, (g = []))
      g.push(i)
    }
    return [...m.values()].filter((g) => g.length > 1)
  }
}
