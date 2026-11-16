import { core } from '../ctx'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import type { Candidate } from '../../ai/faces/cluster'
import { FAST, HQ, MIN_FACES, QUALITY_GATE, activeModel, getState, hqAvailable, setState, thresholds, type EmbedderId } from './state'
import { alivePeople, inTx, refreshClusters, refreshFaceCounts } from './people'
import { announce } from './notify'
import { decide, mapClusters } from './decisions'

export { decide, mapClusters, type Decision } from './decisions'

/**
 * Recognition of known people and clustering of unknown faces (AI_ARCHITECTURE §3.4–3.5). Vector math runs in the AI
 * process; this module feeds it catalog facts (assignments, rejections, photos) and applies the decisions
 * (pure decision logic: decisions.ts). `confirmed` faces are never changed here.
 */

const encrypt = () => setting('faces.encryptVectors')
const POOL_LIMIT = 20000

/** SQL predicate: face has a vector for the model (faces embedded with AuraFace also carry SFace vectors). */
const coveredSql = (model: EmbedderId) => (model === HQ ? `f.embedder_id = '${HQ}'` : 'f.embedder_id IS NOT NULL')

// ---------------------------------------------------------------------------------------------------------------
// Prototypes

export async function refreshPrototypes(personIds: number[], model: EmbedderId = activeModel()): Promise<void> {
  const ids = [...new Set(personIds)]
  if (!ids.length) return
  const alive = new Set(alivePeople(ids))
  const gone = ids.filter((id) => !alive.has(id))
  if (gone.length) await core.ai.call('faces.deletePrototypes', { personIds: gone })
  const goodSql = `SELECT f.id FROM faces f WHERE f.person_id = ? AND f.assignment = 'confirmed' AND ${coveredSql(model)} AND coalesce(f.quality, 0) >= ?
     ORDER BY f.quality DESC, f.id LIMIT 2000`
  const anySql = `SELECT f.id FROM faces f WHERE f.person_id = ? AND f.assignment = 'confirmed' AND ${coveredSql(model)} ORDER BY f.id LIMIT 2000`
  const persons = [...alive].map((personId) => {
    let faceIds = core.sql.col(goodSql, personId, QUALITY_GATE)
    if (!faceIds.length) faceIds = core.sql.col(anySql, personId)
    return { personId, faceIds }
  })
  for (const c of chunks(persons, 200)) await core.ai.call('faces.prototypes', { model, persons: c, encrypt: encrypt() })
}

// ---------------------------------------------------------------------------------------------------------------
// Matching

interface OpenFace {
  id: number
  photo_id: number
  assignment: 'none' | 'suggested' | 'auto'
  person_id: number | null
  suggested_person_id: number | null
  match_score: number | null
}

/** Apply match results to open faces; returns people whose counts changed. */
function applyMatches(matches: { faceId: number; cands: Candidate[] }[], model: EmbedderId): { persons: Set<number>; photos: Set<number>; changed: number } {
  const persons = new Set<number>()
  const photos = new Set<number>()
  let changed = 0
  if (!matches.length) return { persons, photos, changed }
  const candsOf = new Map(matches.map((m) => [m.faceId, m.cands]))
  const rows: OpenFace[] = []
  for (const c of chunks(matches.map((m) => m.faceId))) {
    rows.push(
      ...core.sql.db
        .prepare<unknown[], OpenFace>(
          `SELECT id, photo_id, assignment, person_id, suggested_person_id, match_score FROM faces
           WHERE id IN (${qs(c.length)}) AND assignment IN ('none','suggested','auto')`
        )
        .all(...c)
    )
  }
  if (!rows.length) return { persons, photos, changed }
  const rej = new Set<string>()
  for (const c of chunks(rows.map((r) => r.id))) {
    for (const r of core.sql.db
      .prepare<unknown[], { face_id: number; person_id: number }>(`SELECT face_id, person_id FROM face_rejections WHERE face_id IN (${qs(c.length)})`)
      .all(...c))
      rej.add(`${r.face_id}:${r.person_id}`)
  }
  const confirmed = new Map(
    core.sql
      .all<{ id: number; n: number }>(
        `SELECT person_id AS id, count(*) AS n FROM faces WHERE assignment = 'confirmed' AND person_id IS NOT NULL GROUP BY person_id`
      )
      .map((r) => [r.id, r.n])
  )
  const deciding = new Set(rows.map((r) => r.id))
  const blockedBy = new Map<number, Set<number>>()
  const photoIds = [...new Set(rows.map((r) => r.photo_id))]
  for (const c of chunks(photoIds)) {
    for (const r of core.sql.db
      .prepare<unknown[], { id: number; photo_id: number; person_id: number }>(
        `SELECT id, photo_id, person_id FROM faces WHERE photo_id IN (${qs(c.length)}) AND person_id IS NOT NULL AND assignment IN ('confirmed','auto')`
      )
      .all(...c)) {
      if (deciding.has(r.id)) continue
      ;(blockedBy.get(r.photo_id) ?? blockedBy.set(r.photo_id, new Set()).get(r.photo_id)!).add(r.person_id)
    }
  }
  const decisions = decide(
    rows.map((r) => ({ id: r.id, photoId: r.photo_id, cands: candsOf.get(r.id) ?? [] })),
    thresholds(model),
    (f, p) => rej.has(`${f}:${p}`),
    (p) => confirmed.get(p) ?? 0,
    (ph) => blockedBy.get(ph) ?? new Set()
  )
  const now = Date.now()
  const upd = core.sql.q(
    `UPDATE faces SET assignment = ?, person_id = ?, suggested_person_id = ?, match_score = ?,
       cluster_id = CASE WHEN ? = 'auto' THEN NULL ELSE cluster_id END, updated_at = ? WHERE id = ?`
  )
  inTx(() => {
    for (const r of rows) {
      const d = decisions.get(r.id)!
      const same =
        d.assignment === r.assignment &&
        d.personId === r.person_id &&
        d.suggestedId === r.suggested_person_id &&
        (d.score === null ? r.match_score === null : r.match_score !== null && Math.abs(d.score - r.match_score) < 1e-4)
      if (same) continue
      upd.run(d.assignment, d.personId, d.suggestedId, d.score, d.assignment, now, r.id)
      changed++
      photos.add(r.photo_id)
      if (r.person_id) persons.add(r.person_id)
      if (d.personId) persons.add(d.personId)
      if (r.suggested_person_id) persons.add(r.suggested_person_id)
      if (d.suggestedId) persons.add(d.suggestedId)
    }
    if (persons.size || photos.size) refreshFaceCounts([...photos], [...persons])
  })
  return { persons, photos, changed }
}

async function matchAndApply(faceIds: number[], model: EmbedderId): Promise<{ persons: Set<number>; photos: Set<number>; changed: number }> {
  const persons = new Set<number>()
  const photos = new Set<number>()
  let changed = 0
  for (const c of chunks(faceIds, 5000)) {
    const matches = await core.ai.call<{ faceId: number; cands: Candidate[] }[]>('faces.match', { model, faceIds: c, topK: 5 })
    // Every face with a readable vector comes back (empty candidates without prototypes → 'none'); faces whose
    // vector is missing or undecryptable are left as they are.
    const r = applyMatches(matches, model)
    r.persons.forEach((p) => persons.add(p))
    r.photos.forEach((p) => photos.add(p))
    changed += r.changed
  }
  return { persons, photos, changed }
}

// ---------------------------------------------------------------------------------------------------------------
// Clustering

interface PoolRow {
  id: number
  photo_id: number
  cluster_id: number | null
}

/** Unassigned faces eligible for clustering (two variants by model: prepared uncached, like before). */
const poolOf = (model: EmbedderId): PoolRow[] =>
  core.sql.db
    .prepare<unknown[], PoolRow>(
      `SELECT f.id, f.photo_id, f.cluster_id FROM faces f
       WHERE f.person_id IS NULL AND f.assignment IN ('none','suggested') AND coalesce(f.quality, 0) >= ${QUALITY_GATE} AND ${coveredSql(model)}
       ORDER BY f.id DESC LIMIT ${POOL_LIMIT}`
    )
    .all()

async function incremental(faceIds: number[], model: EmbedderId): Promise<void> {
  const fresh: { id: number; photo_id: number }[] = []
  for (const c of chunks(faceIds)) {
    fresh.push(
      ...core.sql.db
        .prepare<unknown[], { id: number; photo_id: number }>(
          `SELECT f.id, f.photo_id FROM faces f WHERE f.id IN (${qs(c.length)}) AND f.person_id IS NULL AND f.cluster_id IS NULL
           AND f.assignment IN ('none','suggested') AND coalesce(f.quality, 0) >= ? AND ${coveredSql(model)}`
        )
        .all(...c, QUALITY_GATE)
    )
  }
  if (!fresh.length) return
  const freshIds = new Set(fresh.map((f) => f.id))
  const pool = poolOf(model).filter((r) => !freshIds.has(r.id))
  const assign = await core.ai.call<[number, number][]>('faces.incremental', {
    model,
    pool: { ids: pool.map((p) => p.id), photos: pool.map((p) => p.photo_id), labels: pool.map((p) => p.cluster_id ?? 0) },
    fresh: { ids: fresh.map((f) => f.id), photos: fresh.map((f) => f.photo_id) },
    t: thresholds(model).cluster,
    minFaces: MIN_FACES
  })
  if (!assign.length) return
  const now = Date.now()
  inTx(() => {
    const created = new Map<number, number>()
    const upd = core.sql.q('UPDATE faces SET cluster_id = ? WHERE id = ? AND person_id IS NULL')
    for (const [faceId, label] of assign) {
      let id = label
      if (label < 0) {
        id = created.get(label) ?? 0
        if (!id) {
          id = Number(core.sql.q('INSERT INTO face_clusters(model_id, size, updated_at) VALUES (?, 0, ?)').run(model, now).lastInsertRowid)
          created.set(label, id)
        }
      }
      upd.run(id, faceId)
    }
    refreshClusters()
  })
}

let refining = false

/**
 * Batch refinement (idle): deterministic re-clustering of the unassigned pool; cluster ids stay stable where the
 * membership overlap is ≥ 50%, so the UI doesn't reshuffle. Ignored clusters keep their flag when matched; groups the
 * user merged (locked) are left out, so a merge sticks (incremental clustering can still add new faces to them).
 */
export async function batchRefine(force = false): Promise<void> {
  if (refining || !setting('faces.enabled')) return
  refining = true
  try {
    const model = activeModel()
    const locked = new Set(core.sql.col('SELECT id FROM face_clusters WHERE locked = 1'))
    const pool = poolOf(model).filter((r) => r.cluster_id === null || !locked.has(r.cluster_id))
    const last = Number(getState('cluster.lastCount') ?? -1)
    const dirty = getState('cluster.dirty') === '1'
    if (!force && !dirty && last >= 0 && Math.abs(pool.length - last) < Math.max(20, last * 0.05)) return
    const ids = [...pool].sort((a, b) => a.id - b.id)
    const clusters = await core.ai.call<number[][]>('faces.cluster', {
      model,
      faceIds: ids.map((p) => p.id),
      photos: ids.map((p) => p.photo_id),
      t: thresholds(model).cluster,
      minFaces: MIN_FACES
    })
    applyClusters(pool, clusters, model)
    setState('cluster.lastCount', String(pool.length))
    setState('cluster.dirty', null)
    announce([], true)
  } catch (err) {
    log.warn('face cluster refinement failed', String(err))
  } finally {
    refining = false
  }
}

function applyClusters(pool: { id: number; cluster_id: number | null }[], clusters: number[][], model: EmbedderId): void {
  const oldOf = new Map(pool.map((p) => [p.id, p.cluster_id]))
  const mapped = mapClusters(oldOf, clusters)
  const now = Date.now()
  inTx(() => {
    const target = new Map<number, number>()
    clusters.forEach((members, i) => {
      let id = mapped[i]
      if (id === null) id = Number(core.sql.q('INSERT INTO face_clusters(model_id, size, updated_at) VALUES (?, 0, ?)').run(model, now).lastInsertRowid)
      else core.sql.q('UPDATE face_clusters SET model_id = ?, updated_at = ? WHERE id = ?').run(model, now, id)
      for (const f of members) target.set(f, id)
    })
    const upd = core.sql.q('UPDATE faces SET cluster_id = ? WHERE id = ?')
    for (const p of pool) {
      const t = target.get(p.id) ?? null
      if (t !== p.cluster_id) upd.run(t, p.id)
    }
    // Old clusters that didn't survive lose any remaining (non-pool) members.
    const survivors = new Set(mapped.filter((x): x is number => x !== null))
    for (const old of new Set([...oldOf.values()].filter((x): x is number => !!x))) {
      if (survivors.has(old)) continue
      core.sql.q('UPDATE faces SET cluster_id = NULL WHERE cluster_id = ?').run(old)
      core.sql.q('DELETE FROM face_clusters WHERE id = ?').run(old)
    }
    refreshClusters()
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points

/** New / re-detected faces: match against people, then incremental clustering of what stays unknown. */
export async function recognize(faceIds: number[]): Promise<void> {
  if (!faceIds.length) return
  const model = activeModel()
  const open: number[] = []
  for (const c of chunks(faceIds)) {
    open.push(
      ...core.sql.db
        .prepare<unknown[], number>(
          `SELECT f.id FROM faces f WHERE f.id IN (${qs(c.length)}) AND f.assignment IN ('none','suggested','auto') AND ${coveredSql(model)}`
        )
        .pluck()
        .all(...c)
    )
  }
  const r = await matchAndApply(open, model)
  await incremental(open, model)
  announce([...r.photos], r.changed > 0)
}

let rescoreTimer: NodeJS.Timeout | null = null
let rescoring: Promise<void> | null = null
let rescoreAgain = false

/** Debounced re-score of every open face (none/suggested/auto) — after prototype changes, preset or model switch. */
export function scheduleRescore(delayMs = 1500): void {
  clearTimeout(rescoreTimer ?? undefined)
  rescoreTimer = setTimeout(() => {
    rescoreTimer = null
    if (rescoring) {
      rescoreAgain = true
      return
    }
    rescoring = rescoreAll()
      .catch((err: unknown) => log.warn('face rescore failed', String(err)))
      .finally(() => {
        rescoring = null
        if (rescoreAgain) {
          rescoreAgain = false
          scheduleRescore(200)
        }
      })
  }, delayMs)
  rescoreTimer.unref?.()
}

async function rescoreAll(): Promise<void> {
  if (!setting('faces.enabled')) return
  const model = activeModel()
  const ids = core.sql.col(`SELECT f.id FROM faces f WHERE f.assignment IN ('none','suggested','auto') AND ${coveredSql(model)} ORDER BY f.id`)
  const r = await matchAndApply(ids, model)
  if (r.changed) announce([...r.photos], true)
}

/** After user corrections: rebuild those people's prototypes and re-score open faces. */
export async function personsChanged(personIds: number[]): Promise<void> {
  try {
    await refreshPrototypes(personIds)
  } catch (err) {
    log.warn('prototype refresh failed', String(err))
  }
  scheduleRescore()
}

/**
 * Two-stage indexing: once AuraFace covers every embedded face (and no faces_hq work remains), switch recognition
 * and clustering to it — silently: prototypes rebuilt, open faces re-scored, clusters refined. Switches back to SFace
 * when high accuracy is turned off or the model is removed.
 */
export async function ensureActiveModel(): Promise<void> {
  // Raw state string; only ever written below with an EmbedderId (an unknown value just fails the equality check).
  const stored = (getState('activeModel') as EmbedderId | null) ?? FAST
  let desired: EmbedderId = FAST
  if (hqAvailable()) {
    const pendingHq = core.sql.val(`SELECT count(*) AS n FROM processing_state WHERE task = 'faces_hq' AND status = 'pending'`) ?? 0
    const fastOnly = core.sql.val(`SELECT count(*) AS n FROM faces WHERE embedder_id = ? AND assignment <> 'ignored'`, FAST) ?? 0
    const embedded = core.sql.val(`SELECT count(*) AS n FROM faces WHERE embedder_id IS NOT NULL`) ?? 0
    if (!pendingHq && !fastOnly && embedded > 0) desired = HQ
  }
  if (desired === stored && !(stored === HQ && !hqAvailable())) return
  setState('activeModel', desired)
  log.info('face recognition model switched', { from: stored, to: desired })
  const people = core.sql.col(`SELECT DISTINCT person_id AS id FROM faces WHERE assignment = 'confirmed' AND person_id IS NOT NULL`)
  await refreshPrototypes(people, desired)
  setState('cluster.dirty', '1')
  scheduleRescore(100)
  void batchRefine(true)
}
