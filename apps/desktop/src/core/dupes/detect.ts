import type { DupKind } from '@shared/contract/dupes'
import { HashIndex, UnionFind, popcount32 } from './hamming'

/**
 * Duplicate detection (AI-02), pure and O(n · k): exact = identical BLAKE3 content hash; size = identical file size
 * and pixel dimensions while content is different/unknown; content = dHash within `contentDistance` bits (band
 * multi-index) with matching mean colour and aspect ratio; near = embedding pairs (computed by the AI index within a
 * capture-time window) above the threshold. Groups are connected components; each photo is in at most one group
 * per kind. Content groups that only repeat an exact group, and near groups contained in one exact/content group,
 * are dropped so every group tells the user something new.
 */

export interface DupRow {
  id: number
  size: number
  w: number | null
  h: number | null
  /** BLAKE3 hex, null until hashed. */
  hash: string | null
  /** dHash halves, null until the thumbnail task ran. */
  hi: number | null
  lo: number | null
  /** Mean colour 0xRRGGBB. */
  rgb: number | null
}

export interface Candidate {
  kind: DupKind
  /** Ascending photo ids. */
  ids: number[]
  score: number
  /** Per photo: closest distance to another member (dHash bits for content, cosine for near). */
  distance: Map<number, number>
}

export interface DetectOptions {
  contentDistance: number
  /** [photoA, photoB, cosine] from the embedding index. */
  nearPairs?: [number, number, number][]
}

/** Mean-colour distance (Euclidean RGB) above which two photos are not visual duplicates. */
export const MAX_RGB_DIST = 24
/** Relative aspect-ratio tolerance for visual duplicates (crops are not duplicates). */
export const MAX_ASPECT_DELTA = 0.03
/** dHashes with fewer than this many 0 or 1 bits carry too little structure (flat images, smooth gradients). */
export const MIN_HASH_INFO = 7

/** Euclidean distance of two 0xRRGGBB colours (0–441.7). */
export function rgbDist(a: number, b: number): number {
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255)
  const dg = ((a >> 8) & 255) - ((b >> 8) & 255)
  const db = (a & 255) - (b & 255)
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

/** Low-information hash: nearly all bits equal, so unrelated smooth images collide. */
export function weakHash(hi: number, lo: number): boolean {
  const ones = popcount32(hi) + popcount32(lo)
  return ones < MIN_HASH_INFO || 64 - ones < MIN_HASH_INFO
}

function aspectMatch(a: DupRow, b: DupRow): boolean {
  if (!a.w || !a.h || !b.w || !b.h) return true
  const ra = a.w / a.h
  const rb = b.w / b.h
  return Math.abs(ra / rb - 1) <= MAX_ASPECT_DELTA
}

const sortedIds = (rows: DupRow[]): number[] => rows.map((r) => r.id).sort((a, b) => a - b)

/** True when every id carries the same known content hash (an exact group already covers them). */
function allSameHash(ids: number[], hashOf: Map<number, string | null>): boolean {
  const h = hashOf.get(ids[0])
  return !!h && ids.every((id) => hashOf.get(id) === h)
}

function groupBy<K>(rows: DupRow[], key: (r: DupRow) => K | null): DupRow[][] {
  const m = new Map<K, DupRow[]>()
  for (const r of rows) {
    const k = key(r)
    if (k === null) continue
    let g = m.get(k)
    if (!g) m.set(k, (g = []))
    g.push(r)
  }
  return [...m.values()].filter((g) => g.length > 1)
}

/** Groups whose members all belong to one group of `cover` (by photo → group index). */
function coveredBy(ids: number[], cover: Map<number, number>): boolean {
  const g = cover.get(ids[0])
  return g !== undefined && ids.every((id) => cover.get(id) === g)
}

export function detect(rows: DupRow[], opts: DetectOptions): Candidate[] {
  const out: Candidate[] = []
  const hashOf = new Map(rows.map((r) => [r.id, r.hash]))
  const zero = (ids: number[]) => new Map(ids.map((id) => [id, 0]))

  // exact
  const cover = new Map<number, number>()
  for (const g of groupBy(rows, (r) => r.hash)) {
    const ids = sortedIds(g)
    for (const id of ids) cover.set(id, out.length)
    out.push({ kind: 'exact', ids, score: 1, distance: zero(ids) })
  }

  // size: same bytes and dimensions, content not proven identical
  for (const g of groupBy(rows, (r) => (r.size > 0 && r.w && r.h ? `${r.size}:${r.w}x${r.h}` : null))) {
    const ids = sortedIds(g)
    if (allSameHash(ids, hashOf)) continue
    out.push({ kind: 'size', ids, score: 1, distance: zero(ids) })
  }

  // content: dHash radius search with colour / aspect guards
  const hashed = rows.filter((r) => r.hi !== null && r.lo !== null && !weakHash(r.hi, r.lo))
  const idx = new HashIndex(
    Uint32Array.from(hashed, (r) => r.hi!),
    Uint32Array.from(hashed, (r) => r.lo!)
  )
  const pairs = idx.pairsWithin(opts.contentDistance, (i, j) => {
    const a = hashed[i]
    const b = hashed[j]
    if (a.rgb !== null && b.rgb !== null && rgbDist(a.rgb, b.rgb) > MAX_RGB_DIST) return false
    return aspectMatch(a, b)
  })
  const uf = new UnionFind(hashed.length)
  const best = new Map<number, number>()
  const keepMin = (m: Map<number, number>, id: number, v: number) => m.set(id, Math.min(m.get(id) ?? v, v))
  for (let k = 0; k < pairs.length; k += 3) {
    const [i, j, d] = [pairs[k], pairs[k + 1], pairs[k + 2]]
    uf.union(i, j)
    keepMin(best, hashed[i].id, d)
    keepMin(best, hashed[j].id, d)
  }
  const contentCover = new Map<number, number>()
  for (const g of uf.groups()) {
    const ids = sortedIds(g.map((i) => hashed[i]))
    if (allSameHash(ids, hashOf)) continue
    const worst = Math.max(...ids.map((id) => best.get(id) ?? 0))
    for (const id of ids) contentCover.set(id, out.length)
    out.push({ kind: 'content', ids, score: 1 - worst / 64, distance: new Map(ids.map((id) => [id, best.get(id) ?? 0])) })
  }

  // near: embedding pairs → components
  if (opts.nearPairs?.length) {
    const pos = new Map<number, number>()
    const nodes: number[] = []
    const at = (id: number) => {
      let p = pos.get(id)
      if (p === undefined) {
        p = nodes.length
        pos.set(id, p)
        nodes.push(id)
      }
      return p
    }
    const sim = new Map<number, number>()
    const keepMax = (id: number, v: number) => sim.set(id, Math.max(sim.get(id) ?? v, v))
    const edges = opts.nearPairs.map(([a, b, s]) => [at(a), at(b), s] as const)
    const nuf = new UnionFind(nodes.length)
    for (const [a, b, s] of edges) {
      nuf.union(a, b)
      keepMax(nodes[a], s)
      keepMax(nodes[b], s)
    }
    for (const g of nuf.groups()) {
      const ids = g.map((i) => nodes[i]).sort((a, b) => a - b)
      if (coveredBy(ids, cover) || coveredBy(ids, contentCover)) continue
      const scores = ids.map((id) => sim.get(id) ?? 0)
      out.push({ kind: 'near', ids, score: Math.min(...scores), distance: new Map(ids.map((id, i) => [id, scores[i]])) })
    }
  }
  return out
}

export interface KeeperFacts {
  id: number
  w: number | null
  h: number | null
  size: number
  /** rating + tags + albums + label/flag/favourite/title/caption presence. */
  meta: number
  /** Oldest of capture time and file mtime (ms), null when unknown. */
  age: number | null
  /** Whole-image Laplacian variance (photos.blur_score), null when not measured. */
  blur: number | null
  /** Best face focus (eyes, else face Laplacian variance) among detected faces, null without faces. */
  faceFocus: number | null
  /** Worse of the under/over-exposure severities (0–1), null when not measured. */
  exposure: number | null
}

/** Shot quality is compared in steps of this size, so measurement noise between near-identical frames is a tie. */
const QUALITY_STEP = 0.03

/**
 * Shot quality 0–1 (AI-07): sharpness (or, when every candidate has faces, half sharpness / half face focus) minus
 * an exposure penalty. Laplacian variances map through the same saturating curve as the focus check.
 */
function shotQuality(f: KeeperFacts, useFaces: boolean): number {
  const sharp = f.blur === null ? 0 : 1 - Math.exp(-f.blur / 120)
  const face = useFaces && f.faceFocus !== null ? 1 - Math.exp(-f.faceFocus / 160) : null
  return (face === null ? sharp : (sharp + face) / 2) - 0.5 * (f.exposure ?? 0)
}

/**
 * Best copy to keep: highest resolution → largest file → most metadata/rating → oldest → lowest id. Near duplicates
 * (different shots of the same scene) are first ranked by shot quality — sharpness, face focus, exposure — when every
 * candidate has a sharpness score; copies of one shot (exact / size / content) have the same quality by definition.
 */
export function pickKeeper(facts: KeeperFacts[], kind: DupKind): number {
  const px = (f: KeeperFacts) => (f.w ?? 0) * (f.h ?? 0)
  const byQuality = kind === 'near' && facts.every((f) => f.blur !== null)
  const useFaces = facts.every((f) => f.faceFocus !== null)
  const q = new Map(facts.map((f) => [f.id, byQuality ? Math.round(shotQuality(f, useFaces) / QUALITY_STEP) : 0]))
  return [...facts].sort(
    (a, b) => q.get(b.id)! - q.get(a.id)! || px(b) - px(a) || b.size - a.size || b.meta - a.meta || (a.age ?? Infinity) - (b.age ?? Infinity) || a.id - b.id
  )[0].id
}
