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

/** idx 0 = centroid (support = n); idx 1… = up to 8 medoids from k-medoids over the confirmed faces. */
export function computePrototypes(vecs: Float32Array[], maxMedoids = MAX_MEDOIDS): ProtoOut[] {
  if (!vecs.length) return []
  const centroid = centroidOf(vecs)
  const out: ProtoOut[] = [{ vec: centroid, support: vecs.length }]
  if (vecs.length <= maxMedoids) {
    for (const v of vecs) out.push({ vec: v, support: 1 })
    return out
  }
  // Farthest-point init starting from the face closest to the centroid.
  let first = 0
  let best = -Infinity
  vecs.forEach((v, i) => {
    const s = cosine(v, centroid)
    if (s > best) {
      best = s
      first = i
    }
  })
  const med = [first]
  const near = vecs.map((v) => cosine(v, vecs[first]))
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
    vecs.forEach((v, i) => (near[i] = Math.max(near[i], cosine(v, vecs[pick]))))
  }
  let groups: number[][] = []
  for (let iter = 0; iter < 5; iter++) {
    groups = med.map(() => [])
    vecs.forEach((v, i) => {
      let g = 0
      let s = -Infinity
      med.forEach((m, k) => {
        const c = cosine(v, vecs[m])
        if (c > s) {
          s = c
          g = k
        }
      })
      groups[g].push(i)
    })
    let changed = false
    groups.forEach((members, k) => {
      if (!members.length) return
      // Evenly spaced sample keeps the update O(400²) for very large groups.
      const step = Math.max(1, Math.floor(members.length / 400))
      const sample = members.filter((_, i) => i % step === 0)
      let bestM = med[k]
      let bestS = -Infinity
      for (const a of sample) {
        let s = 0
        for (const b of sample) s += cosine(vecs[a], vecs[b])
        if (s > bestS) {
          bestS = s
          bestM = a
        }
      }
      if (bestM !== med[k]) {
        med[k] = bestM
        changed = true
      }
    })
    if (!changed) break
  }
  med.forEach((m, k) => out.push({ vec: vecs[m], support: groups[k]?.length ?? 1 }))
  return out
}

export interface Candidate {
  personId: number
  score: number
}

/** score(face, person) = 0.7 · max medoid cosine + 0.3 · centroid cosine. */
export function matchFace(v: Float32Array, protos: Prototype[], topK = 5): Candidate[] {
  const byPerson = new Map<number, { centroid: number; medoid: number }>()
  for (const p of protos) {
    const c = cosine(v, p.vec)
    let e = byPerson.get(p.personId)
    if (!e) byPerson.set(p.personId, (e = { centroid: -1, medoid: -1 }))
    if (p.idx === 0) e.centroid = c
    else e.medoid = Math.max(e.medoid, c)
  }
  const out: Candidate[] = []
  for (const [personId, e] of byPerson) {
    const medoid = e.medoid > -1 ? e.medoid : e.centroid
    out.push({ personId, score: 0.7 * medoid + 0.3 * e.centroid })
  }
  return out.sort((a, b) => b.score - a.score || a.personId - b.personId).slice(0, topK)
}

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

function pack(vecs: Float32Array[]): { m: Float32Array; d: number } {
  const d = vecs[0]?.length ?? 0
  const m = new Float32Array(vecs.length * d)
  vecs.forEach((v, i) => m.set(v, i * d))
  return { m, d }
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
  const { m, d } = pack(order.map((i) => input.vecs[i]))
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
  for (let i = 0; i < n; i++) {
    const oi = i * d
    for (let j = i + 1; j < n; j++) {
      if (photos[i] === photos[j]) continue
      const oj = j * d
      let s = 0
      for (let q = 0; q < d; q++) s += m[oi + q] * m[oj + q]
      if (s < t) continue
      push(i, j, s)
      push(j, i, s)
    }
    if ((i & 127) === 127) await yieldFn()
  }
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
      const centroid = new Float32Array(d)
      for (const i of members) for (let q = 0; q < d; q++) centroid[q] += m[i * d + q]
      const sim = (i: number) => {
        let s = 0
        for (let q = 0; q < d; q++) s += m[i * d + q] * centroid[q]
        return s
      }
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
  const assign = new Map<number, number>()
  const ids = [...pool.ids]
  const photos = [...pool.photos]
  const labels = [...pool.labels]
  const vecs = [...pool.vecs]
  let provisional = -1
  const order = fresh.ids.map((_, i) => i).sort((a, b) => fresh.ids[a] - fresh.ids[b])
  for (const fi of order) {
    const v = fresh.vecs[fi]
    const near: { idx: number; s: number }[] = []
    for (let j = 0; j < ids.length; j++) {
      if (photos[j] === fresh.photos[fi] || ids[j] === fresh.ids[fi]) continue
      const s = cosine(v, vecs[j])
      if (s >= t) near.push({ idx: j, s })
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
    vecs.push(v)
  }
  return { assign }
}
