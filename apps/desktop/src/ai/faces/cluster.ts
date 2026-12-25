import { BLOCK, withRows, withRowsSync, type F32Rows } from '../simd'
import { cosine, l2normalize } from './embed'
import type { Prototype } from './store'

/**
 * Recognition and clustering math (AI_ARCHITECTURE §3.4–3.5). Pure and deterministic: inputs are processed in
 * ascending face-id order and every tie is broken by id, so repeated runs give identical results.
 */

export interface ProtoOut {
  vec: Float32Array
  support: number
}

export const MAX_MEDOIDS = 8

function centroidOf(vecs: Float32Array[]): Float32Array {
  const c = new Float32Array(vecs[0].length)
  for (const v of vecs) for (let i = 0; i < c.length; i++) c[i] += v[i]
  return l2normalize(c)
}

/** Dot products of row `q` with the first `n` rows. */
function dotsWithAll(m: F32Rows, q: number, n: number): Float32Array {
  const out = new Float32Array(n)
  for (let from = 0; from < n; from += BLOCK) out.set(m.dots(q, from, Math.min(BLOCK, n - from)), from)
  return out
}

/** idx 0 = centroid (support = n); idx 1… = up to 8 medoids from k-medoids over the confirmed faces. */
export function computePrototypes(vecs: Float32Array[], maxMedoids = MAX_MEDOIDS): ProtoOut[] {
  if (!vecs.length) return []
  const centroid = centroidOf(vecs)
  const out: ProtoOut[] = [{ vec: centroid, support: vecs.length }]
  if (vecs.length <= maxMedoids) {
    for (const v of vecs) out.push({ vec: v, support: 1 })
    return out
  }
  // Rows after the faces: the sample of one group at a time (see kMedoids).
  const { med, groups } = withRowsSync([...vecs, centroid], 2 * MEDOID_SAMPLE, (m) => kMedoids(m, vecs, maxMedoids))
  med.forEach((i, k) => out.push({ vec: vecs[i], support: groups[k]?.length ?? 1 }))
  return out
}

/** Faces per group whose similarities decide its medoid: keeps the update O(400²) for very large groups. */
const MEDOID_SAMPLE = 400

/** Rows of `m`: the faces, then their centroid, then room for a sample. Returns face indexes. */
function kMedoids(m: F32Rows, vecs: Float32Array[], maxMedoids: number): { med: number[]; groups: number[][] } {
  const n = vecs.length
  // Farthest-point init starting from the face closest to the centroid.
  let first = 0
  let best = -Infinity
  dotsWithAll(m, n, n).forEach((s, i) => {
    if (s > best) {
      best = s
      first = i
    }
  })
  const med = [first]
  const near = dotsWithAll(m, first, n)
  while (med.length < maxMedoids) {
    let pick = -1
    let low = Infinity
    near.forEach((s, i) => {
      if (s < low && !med.includes(i)) {
        low = s
        pick = i
      }
    })
    if (pick < 0 || low > 0.95) break
    med.push(pick)
    dotsWithAll(m, pick, n).forEach((s, i) => (near[i] = Math.max(near[i], s)))
  }
  let groups: number[][] = []
  for (let iter = 0; iter < 5; iter++) {
    groups = med.map(() => [])
    const sims = med.map((i) => dotsWithAll(m, i, n))
    for (let i = 0; i < n; i++) {
      let g = 0
      for (let k = 1; k < med.length; k++) if (sims[k][i] > sims[g][i]) g = k
      groups[g].push(i)
    }
    let changed = false
    groups.forEach((members, k) => {
      if (!members.length) return
      const step = Math.max(1, Math.floor(members.length / MEDOID_SAMPLE))
      const sample = members.filter((_, i) => i % step === 0)
      sample.forEach((a, i) => m.set(n + 1 + i, vecs[a]))
      let bestM = med[k]
      let bestS = -Infinity
      sample.forEach((a, i) => {
        const s = m.dots(n + 1 + i, n + 1, sample.length).reduce((x, y) => x + y, 0)
        if (s > bestS) {
          bestS = s
          bestM = a
        }
      })
      if (bestM !== med[k]) {
        med[k] = bestM
        changed = true
      }
    })
    if (!changed) break
  }
  return { med, groups }
}

export interface Candidate {
  personId: number
  score: number
}

/** Best people for each face: score(face, person) = 0.7 · max medoid cosine + 0.3 · centroid cosine. */
export function matchFaces(vecs: Float32Array[], protos: Prototype[], topK = 5): Candidate[][] {
  if (!protos.length) return vecs.map(() => [])
  const people = [...new Set(protos.map((p) => p.personId))]
  const slots = new Map(people.map((id, i) => [id, i]))
  const slot = protos.map((p) => slots.get(p.personId)!)
  const centroid = new Float64Array(people.length)
  const medoid = new Float64Array(people.length)
  const n = protos.length
  return withRowsSync(
    protos.map((p) => p.vec),
    1,
    (m) =>
      vecs.map((v) => {
        m.set(n, v)
        centroid.fill(-1)
        medoid.fill(-1)
        for (let from = 0; from < n; from += BLOCK) {
          const s = m.dots(n, from, Math.min(BLOCK, n - from))
          for (let i = 0; i < s.length; i++) {
            const p = slot[from + i]
            if (protos[from + i].idx === 0) centroid[p] = s[i]
            else if (s[i] > medoid[p]) medoid[p] = s[i]
          }
        }
        const out = people.map((personId, p): Candidate => ({ personId, score: 0.7 * (medoid[p] > -1 ? medoid[p] : centroid[p]) + 0.3 * centroid[p] }))
        return out.sort((a, b) => b.score - a.score || a.personId - b.personId).slice(0, topK)
      })
  )
}

export const matchFace = (v: Float32Array, protos: Prototype[], topK = 5): Candidate[] => matchFaces([v], protos, topK)[0]

const CENTROID_SLACK = 0.15

/**
 * Person pairs whose prototypes are close (merge suggestions): score = 0.7 · best medoid–medoid cosine + 0.3 ·
 * centroid cosine (same blend as matchFace), ≥ minScore. Centroids average out per-face noise, so two groups of one
 * person have centroids at least about as close as their faces; pairs with centroids well below minScore are skipped.
 * Returned as [a, b, score] with a < b, best first.
 */
export async function personPairs(protos: Prototype[], minScore: number, yieldFn: () => Promise<void> = async () => {}): Promise<[number, number, number][]> {
  const people = new Map<number, { centroid: Float32Array | null; medoids: Float32Array[] }>()
  for (const p of protos) {
    let e = people.get(p.personId)
    if (!e) people.set(p.personId, (e = { centroid: null, medoids: [] }))
    if (p.idx === 0) e.centroid = p.vec
    else e.medoids.push(p.vec)
  }
  const list = [...people.entries()].filter(([, e]) => e.centroid).sort((a, b) => a[0] - b[0])
  const out: [number, number, number][] = []
  for (let i = 0; i < list.length; i++) {
    const [ia, a] = list[i]
    for (let j = i + 1; j < list.length; j++) {
      const [ib, b] = list[j]
      const centroid = cosine(a.centroid!, b.centroid!)
      if (centroid < minScore - CENTROID_SLACK) continue
      let medoid = -1
      const ma = a.medoids.length ? a.medoids : [a.centroid!]
      const mb = b.medoids.length ? b.medoids : [b.centroid!]
      for (const x of ma) for (const y of mb) medoid = Math.max(medoid, cosine(x, y))
      const score = 0.7 * medoid + 0.3 * centroid
      if (score >= minScore) out.push([ia, ib, score])
    }
    if ((i & 63) === 63) await yieldFn()
  }
  return out.sort((x, y) => y[2] - x[2] || x[0] - y[0] || x[1] - y[1])
}

export interface ClusterInput {
  ids: number[]
  /** Photo of each face (same index as ids): faces of one photo are never linked. */
  photos: number[]
  vecs: Float32Array[]
}

/**
 * Batch clustering: DBSCAN over the mutual-kNN graph (k neighbours with cos ≥ t). Core points need ≥ minFaces − 1
 * mutual neighbours; border points join their most similar core point's cluster; clusters < minFaces dissolve;
 * two faces from the same photo never share a cluster (the weaker one is dropped to noise).
 * Returns clusters as ascending id arrays, ordered by their smallest id.
 */
export async function clusterFaces(
  input: ClusterInput,
  t: number,
  minFaces: number,
  k = 30,
  yieldFn: () => Promise<void> = async () => {}
): Promise<number[][]> {
  const order = input.ids.map((_, i) => i).sort((a, b) => input.ids[a] - input.ids[b])
  const ids = order.map((i) => input.ids[i])
  const photos = order.map((i) => input.photos[i])
  const n = ids.length
  if (!n) return []
  const vecs = order.map((i) => input.vecs[i])
  // Top-k neighbours per point (similarity ≥ t).
  const nb: { j: number; s: number }[][] = Array.from({ length: n }, () => [])
  const push = (i: number, j: number, s: number) => {
    const list = nb[i]
    if (list.length < k) {
      list.push({ j, s })
      if (list.length === k) list.sort((a, b) => a.s - b.s || b.j - a.j)
      return
    }
    if (s <= list[0].s) return
    list[0] = { j, s }
    // Restore ascending order (insertion of the new minimum candidate).
    for (let q = 0; q + 1 < list.length && (list[q].s > list[q + 1].s || (list[q].s === list[q + 1].s && list[q].j < list[q + 1].j)); q++) {
      const tmp = list[q]
      list[q] = list[q + 1]
      list[q + 1] = tmp
    }
  }
  await withRows(vecs, 0, async (m) => {
    for (let i = 0; i < n; i++) {
      for (let from = i + 1; from < n; from += BLOCK) {
        const sims = m.dots(i, from, Math.min(BLOCK, n - from))
        for (let q = 0; q < sims.length; q++) {
          const s = sims[q]
          const j = from + q
          if (s < t || photos[i] === photos[j]) continue
          push(i, j, s)
          push(j, i, s)
        }
      }
      if ((i & 127) === 127) await yieldFn()
    }
  })
  const nset = nb.map((l) => new Set(l.map((x) => x.j)))
  const mutual: { j: number; s: number }[][] = nb.map((l, i) => l.filter((x) => nset[x.j].has(i)).sort((a, b) => b.s - a.s || a.j - b.j))
  const core = mutual.map((l) => l.length >= minFaces - 1)
  const label = new Int32Array(n).fill(-1)
  let next = 0
  for (let i = 0; i < n; i++) {
    if (!core[i] || label[i] >= 0) continue
    const c = next++
    label[i] = c
    const queue = [i]
    while (queue.length) {
      const p = queue.shift()!
      for (const { j } of mutual[p]) {
        if (label[j] >= 0 || !core[j]) continue
        label[j] = c
        queue.push(j)
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (core[i]) continue
    const host = mutual[i].find((x) => core[x.j])
    if (host) label[i] = label[host.j]
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) if (label[i] >= 0) (groups.get(label[i]) ?? groups.set(label[i], []).get(label[i])!).push(i)
  const result: number[][] = []
  for (const members of groups.values()) {
    // Same-photo constraint: keep the face most similar to the rest of the cluster.
    const byPhoto = new Map<number, number[]>()
    for (const i of members) (byPhoto.get(photos[i]) ?? byPhoto.set(photos[i], []).get(photos[i])!).push(i)
    let kept = members
    if (byPhoto.size < members.length) {
      const centroid = centroidOf(members.map((i) => vecs[i]))
      const sim = (i: number) => cosine(vecs[i], centroid)
      kept = []
      for (const list of byPhoto.values()) kept.push(list.reduce((a, b) => (sim(b) > sim(a) ? b : a)))
    }
    if (kept.length >= minFaces) result.push(kept.map((i) => ids[i]).sort((a, b) => a - b))
  }
  return result.sort((a, b) => a[0] - b[0])
}

export interface IncrementalResult {
  /** faceId → existing cluster id, or a negative provisional id for a newly seeded cluster. */
  assign: Map<number, number>
}

/**
 * Incremental clustering on ingest: a new face with ≥ minFaces − 1 neighbours (cos ≥ t, other photos) joins the
 * majority cluster among them; with no clustered neighbours it seeds a new cluster together with them.
 */
export function incrementalCluster(pool: ClusterInput & { labels: number[] }, fresh: ClusterInput, t: number, minFaces: number): IncrementalResult {
  const order = fresh.ids.map((_, i) => i).sort((a, b) => fresh.ids[a] - fresh.ids[b])
  return withRowsSync([...pool.vecs, ...order.map((i) => fresh.vecs[i])], 0, (m) => assignFresh(m, pool, fresh, order, t, minFaces))
}

/** Rows of `m`: the pool, then the new faces in `order` (each joins the pool once it has been handled). */
function assignFresh(
  m: F32Rows,
  pool: ClusterInput & { labels: number[] },
  fresh: ClusterInput,
  order: number[],
  t: number,
  minFaces: number
): IncrementalResult {
  const assign = new Map<number, number>()
  const ids = [...pool.ids]
  const photos = [...pool.photos]
  const labels = [...pool.labels]
  let provisional = -1
  for (const fi of order) {
    const n = ids.length
    const near: { idx: number; s: number }[] = []
    for (let from = 0; from < n; from += BLOCK) {
      const sims = m.dots(n, from, Math.min(BLOCK, n - from))
      for (let q = 0; q < sims.length; q++) {
        const j = from + q
        if (sims[q] >= t && photos[j] !== fresh.photos[fi] && ids[j] !== fresh.ids[fi]) near.push({ idx: j, s: sims[q] })
      }
    }
    let label = 0
    if (near.length >= minFaces - 1) {
      const votes = new Map<number, { n: number; s: number }>()
      for (const x of near) {
        const l = labels[x.idx]
        if (!l) continue
        const e = votes.get(l) ?? { n: 0, s: 0 }
        e.n++
        e.s += x.s
        votes.set(l, e)
      }
      const ranked = [...votes.entries()].sort((a, b) => b[1].n - a[1].n || b[1].s - a[1].s || a[0] - b[0])
      if (ranked.length) label = ranked[0][0]
      else {
        // Seed a cluster from the face and its unclustered neighbours, one face per photo.
        const seen = new Set([fresh.photos[fi]])
        const members = near.sort((a, b) => b.s - a.s || ids[a.idx] - ids[b.idx]).filter((x) => !seen.has(photos[x.idx]) && (seen.add(photos[x.idx]), true))
        if (members.length + 1 >= minFaces) {
          label = provisional--
          for (const x of members) {
            labels[x.idx] = label
            assign.set(ids[x.idx], label)
          }
        }
      }
    }
    if (label) assign.set(fresh.ids[fi], label)
    ids.push(fresh.ids[fi])
    photos.push(fresh.photos[fi])
    labels.push(label)
  }
  return { assign }
}
