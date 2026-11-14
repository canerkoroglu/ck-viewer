import { RpcError } from '@shared/rpc'
import { core } from '../ctx'
import { pushUndo } from '../undo'
import { chunks, fold, qs } from '../util'
import { log } from '../../node/log'
import { confidence } from './state'
import { ensurePerson, inTx, refreshClusters, refreshFaceCounts } from './people'
import { personsChanged, recognize } from './recognize'
import { faceRegionsChanged, photosOfFaces } from './xmp'
import { announce } from './notify'

/**
 * User corrections (AI_ARCHITECTURE §3.7). Every operation snapshots the touched faces / people / rejections /
 * clusters before and after, so undo and redo restore exact catalog state; prototypes and counts follow.
 */

interface FaceState {
  id: number
  person_id: number | null
  suggested_person_id: number | null
  assignment: string
  match_score: number | null
  cluster_id: number | null
}
interface Rej {
  face_id: number
  person_id: number
  created_at: number
}
interface PersonRow {
  id: number
  uuid: string
  name: string
  name_fold: string
  cover_face_id: number | null
  birth_date: string | null
  hidden: number
  face_count: number
  photo_count: number
  created_at: number
  updated_at: number
}
interface ClusterRow {
  id: number
  model_id: string
  size: number
  cover_face_id: number | null
  ignored: number
  updated_at: number
}
interface Snap {
  faces: FaceState[]
  rejections: Rej[]
  people: Map<number, PersonRow>
  clusters: ClusterRow[]
}

function selectIn<T>(sql: (ph: string) => string, ids: number[]): T[] {
  const out: T[] = []
  for (const c of chunks([...new Set(ids)])) out.push(...(core.sql.db.prepare(sql(qs(c.length))).all(...c) as T[]))
  return out
}

function snap(faceIds: number[], personIds: number[]): Snap {
  const faces = selectIn<FaceState>(
    (p) => `SELECT id, person_id, suggested_person_id, assignment, match_score, cluster_id FROM faces WHERE id IN (${p})`,
    faceIds
  )
  const rejections = [
    ...selectIn<Rej>((p) => `SELECT face_id, person_id, created_at FROM face_rejections WHERE face_id IN (${p})`, faceIds),
    ...selectIn<Rej>((p) => `SELECT face_id, person_id, created_at FROM face_rejections WHERE person_id IN (${p})`, personIds)
  ]
  const uniq = new Map(rejections.map((r) => [`${r.face_id}:${r.person_id}`, r]))
  const people = new Map(selectIn<PersonRow>((p) => `SELECT * FROM people WHERE id IN (${p})`, personIds).map((r) => [r.id, r]))
  const clusterIds = faces.map((f) => f.cluster_id).filter((c): c is number => c !== null)
  const clusters = selectIn<ClusterRow>((p) => `SELECT * FROM face_clusters WHERE id IN (${p})`, clusterIds)
  return { faces, rejections: [...uniq.values()], people, clusters }
}

/**
 * Restore a snapshot: people/clusters upserted, face states written, rejections of `faceIds` and of the snapshot's
 * covered people replaced by the snapshot's rows, and `deletePeople` removed.
 */
function restore(s: Snap, faceIds: number[], covered: number[], deletePeople: number[]): void {
  inTx(() => {
    const upP = core.sql.q(
      `INSERT INTO people(id, uuid, name, name_fold, cover_face_id, birth_date, hidden, face_count, photo_count, created_at, updated_at)
       VALUES (@id, @uuid, @name, @name_fold, @cover_face_id, @birth_date, @hidden, @face_count, @photo_count, @created_at, @updated_at)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_fold = excluded.name_fold, cover_face_id = excluded.cover_face_id,
         birth_date = excluded.birth_date, hidden = excluded.hidden, updated_at = excluded.updated_at`
    )
    for (const p of s.people.values()) upP.run(p)
    const upC = core.sql.q(
      `INSERT INTO face_clusters(id, model_id, size, cover_face_id, ignored, updated_at) VALUES (@id, @model_id, @size, @cover_face_id, @ignored, @updated_at)
       ON CONFLICT(id) DO UPDATE SET ignored = excluded.ignored`
    )
    for (const c of s.clusters) upC.run(c)
    const upF = core.sql.q(
      `UPDATE faces SET person_id = @person_id, suggested_person_id = @suggested_person_id, assignment = @assignment,
         match_score = @match_score, cluster_id = @cluster_id, updated_at = ${Date.now()} WHERE id = @id`
    )
    for (const f of s.faces) upF.run(f)
    for (const c of chunks(faceIds)) core.sql.db.prepare(`DELETE FROM face_rejections WHERE face_id IN (${qs(c.length)})`).run(...c)
    for (const c of chunks(covered)) core.sql.db.prepare(`DELETE FROM face_rejections WHERE person_id IN (${qs(c.length)})`).run(...c)
    const insR = core.sql.q('INSERT OR IGNORE INTO face_rejections(face_id, person_id, created_at) VALUES (@face_id, @person_id, @created_at)')
    for (const r of s.rejections) if (!deletePeople.includes(r.person_id)) insR.run(r)
    const del = core.sql.q('DELETE FROM people WHERE id = ?')
    for (const id of deletePeople) del.run(id)
  })
}

async function settle(faceIds: number[], personIds: number[], reopened: number[] = []): Promise<void> {
  const photos = photosOfFaces(faceIds)
  const alive = selectIn<{ id: number }>((p) => `SELECT id FROM people WHERE id IN (${p})`, personIds).map((r) => r.id)
  refreshFaceCounts(photos, alive)
  faceRegionsChanged(photos)
  inTx(() => {
    const q = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
    for (const id of photos) q.run(id)
  })
  announce(photos, true)
  await personsChanged(personIds)
  if (reopened.length) await recognize(reopened).catch((err: unknown) => log.warn('recognition after correction failed', String(err)))
}

function personsOf(faces: FaceState[], into: Set<number>): Set<number> {
  for (const f of faces) for (const p of [f.person_id, f.suggested_person_id]) if (p) into.add(p)
  return into
}

/** Run a correction with undo/redo; `fn` returns people it created/touched and faces it re-opened. */
async function correction(label: string, faceIds: number[], personIds: number[], fn: () => { persons?: number[]; reopened?: number[] } | void): Promise<void> {
  const covered = [...personsOf(faceRows(faceIds), new Set(personIds))]
  const before = snap(faceIds, covered)
  const maxPerson = (core.sql.q('SELECT coalesce(max(id), 0) AS m FROM people').get() as { m: number }).m
  const r = inTx(fn) ?? {}
  const all = [...personsOf(faceRows(faceIds), new Set([...covered, ...(r.persons ?? [])]))]
  const after = snap(faceIds, all)
  const created = all.filter((id) => id > maxPerson)
  const removed = covered.filter((id) => !after.people.has(id))
  await settle(faceIds, all, r.reopened)
  pushUndo({
    label,
    undo: async () => {
      restore(before, faceIds, covered, created)
      refreshClusters()
      await settle(faceIds, all)
    },
    redo: async () => {
      restore(after, faceIds, all, removed)
      refreshClusters()
      await settle(faceIds, all)
    }
  })
}

const now = () => Date.now()

function faceRows(ids: number[]): FaceState[] {
  return selectIn<FaceState>((p) => `SELECT id, person_id, suggested_person_id, assignment, match_score, cluster_id FROM faces WHERE id IN (${p})`, ids)
}

function confirmTo(faceIds: number[], personId: number, rejectPrevious: boolean): void {
  const rows = faceRows(faceIds)
  const set = core.sql.q(
    `UPDATE faces SET person_id = ?, assignment = 'confirmed', suggested_person_id = NULL, match_score = NULL, cluster_id = NULL, updated_at = ? WHERE id = ?`
  )
  const rej = core.sql.q('INSERT OR IGNORE INTO face_rejections(face_id, person_id, created_at) VALUES (?,?,?)')
  const unrej = core.sql.q('DELETE FROM face_rejections WHERE face_id = ? AND person_id = ?')
  const t = now()
  for (const f of rows) {
    if (rejectPrevious && f.person_id && f.person_id !== personId) rej.run(f.id, f.person_id, t)
    unrej.run(f.id, personId)
    set.run(personId, t, f.id)
  }
}

export async function assignFaces(faceIds: number[], target: { personId?: number; name?: string }): Promise<number> {
  let personId = target.personId ?? 0
  if (personId && !core.sql.q('SELECT 1 FROM people WHERE id = ?').get(personId)) throw new RpcError('NOT_FOUND', 'person not found')
  await correction('Move faces', faceIds, personId ? [personId] : [], () => {
    if (!personId) personId = ensurePerson(target.name!)
    confirmTo(faceIds, personId, true)
    return { persons: [personId] }
  })
  return personId
}

export async function createPerson(name: string, faceIds: number[]): Promise<number> {
  let id = 0
  await correction(`New person “${name}”`, faceIds, [], () => {
    id = ensurePerson(name)
    if (faceIds.length) confirmTo(faceIds, id, true)
    return { persons: [id] }
  })
  return id
}

export async function confirmFaces(faceIds: number[]): Promise<number> {
  let n = 0
  await correction('Confirm faces', faceIds, [], () => {
    const t = now()
    const q = core.sql.q(
      `UPDATE faces SET person_id = coalesce(person_id, suggested_person_id), assignment = 'confirmed', suggested_person_id = NULL,
         match_score = NULL, cluster_id = NULL, updated_at = ? WHERE id = ? AND assignment IN ('auto','suggested') AND coalesce(person_id, suggested_person_id) IS NOT NULL`
    )
    for (const id of faceIds) n += q.run(t, id).changes
  })
  return n
}

export async function rejectFaces(faceIds: number[], personId?: number): Promise<number> {
  let n = 0
  await correction('Not this person', faceIds, personId ? [personId] : [], () => {
    const t = now()
    const rej = core.sql.q('INSERT OR IGNORE INTO face_rejections(face_id, person_id, created_at) VALUES (?,?,?)')
    const clear = core.sql.q(
      `UPDATE faces SET person_id = NULL, suggested_person_id = NULL, assignment = 'none', match_score = NULL, updated_at = ? WHERE id = ?`
    )
    const reopened: number[] = []
    for (const f of faceRows(faceIds)) {
      const p = personId ?? f.person_id ?? f.suggested_person_id
      if (!p || f.assignment === 'ignored') continue
      rej.run(f.id, p, t)
      if (f.person_id === p || f.suggested_person_id === p) {
        clear.run(t, f.id)
        reopened.push(f.id)
      }
      n++
    }
    return { reopened }
  })
  return n
}

export async function ignoreFaces(faceIds: number[], ignored: boolean): Promise<number> {
  let n = 0
  await correction(ignored ? 'Ignore faces' : 'Unignore faces', faceIds, [], () => {
    const t = now()
    if (ignored) {
      const q = core.sql.q(
        `UPDATE faces SET assignment = 'ignored', person_id = NULL, suggested_person_id = NULL, match_score = NULL, cluster_id = NULL, updated_at = ? WHERE id = ?`
      )
      for (const id of faceIds) n += q.run(t, id).changes
      return
    }
    const q = core.sql.q(`UPDATE faces SET assignment = 'none', updated_at = ? WHERE id = ? AND assignment = 'ignored'`)
    for (const id of faceIds) n += q.run(t, id).changes
    return { reopened: faceIds }
  })
  return n
}

export async function acceptAbove(personId: number, minConfidence: number): Promise<number> {
  const rows = core.sql.q(`SELECT id, match_score FROM faces WHERE suggested_person_id = ? AND assignment = 'suggested'`).all(personId) as {
    id: number
    match_score: number | null
  }[]
  const ids = rows.filter((r) => (confidence(r.match_score) ?? 0) >= minConfidence).map((r) => r.id)
  if (!ids.length) return 0
  await correction('Accept suggestions', ids, [personId], () => {
    confirmTo(ids, personId, false)
  })
  return ids.length
}

export async function nameCluster(clusterId: number, target: { personId?: number; name?: string }, exclude: number[]): Promise<number> {
  const members = (core.sql.q('SELECT id FROM faces WHERE cluster_id = ?').all(clusterId) as { id: number }[]).map((r) => r.id)
  if (!members.length) throw new RpcError('NOT_FOUND', 'cluster not found')
  const ex = new Set(exclude)
  const keep = members.filter((id) => !ex.has(id))
  let personId = target.personId ?? 0
  await correction(`Name “${target.name ?? 'person'}”`, members, personId ? [personId] : [], () => {
    if (!personId) personId = ensurePerson(target.name!)
    confirmTo(keep, personId, false)
    // Deselected outliers are not this person.
    const t = now()
    const rej = core.sql.q('INSERT OR IGNORE INTO face_rejections(face_id, person_id, created_at) VALUES (?,?,?)')
    const out = core.sql.q('UPDATE faces SET cluster_id = NULL, updated_at = ? WHERE id = ?')
    for (const id of members) if (ex.has(id)) (rej.run(id, personId, t), out.run(t, id))
    return { persons: [personId] }
  })
  return personId
}

export async function mergePeople(ids: number[], into: number): Promise<void> {
  const from = [...new Set(ids)].filter((id) => id !== into)
  if (!from.length) return
  if (!core.sql.q('SELECT 1 FROM people WHERE id = ?').get(into)) throw new RpcError('NOT_FOUND', 'person not found')
  const all = (
    core.sql.db
      .prepare(`SELECT id FROM faces WHERE person_id IN (${qs(from.length)}) OR suggested_person_id IN (${qs(from.length)})`)
      .all(...from, ...from) as { id: number }[]
  ).map((r) => r.id)
  const name = (core.sql.q('SELECT name FROM people WHERE id = ?').get(into) as { name: string }).name
  await correction(`Merge into “${name}”`, all, [into, ...from], () => {
    const t = now()
    for (const c of chunks(from)) {
      const ph = qs(c.length)
      core.sql.db.prepare(`UPDATE faces SET person_id = ?, updated_at = ? WHERE person_id IN (${ph})`).run(into, t, ...c)
      core.sql.db.prepare(`UPDATE faces SET suggested_person_id = ?, updated_at = ? WHERE suggested_person_id IN (${ph})`).run(into, t, ...c)
      core.sql.db
        .prepare(
          `INSERT OR IGNORE INTO face_rejections(face_id, person_id, created_at) SELECT face_id, ?, created_at FROM face_rejections WHERE person_id IN (${ph})`
        )
        .run(into, ...c)
      core.sql.db.prepare(`DELETE FROM people WHERE id IN (${ph})`).run(...c)
    }
    // A rejection can't stand against a face now confirmed for the merged person.
    core.sql
      .q(`DELETE FROM face_rejections WHERE person_id = ? AND face_id IN (SELECT id FROM faces WHERE person_id = ? AND assignment = 'confirmed')`)
      .run(into, into)
  })
}

export async function deletePerson(id: number): Promise<void> {
  const faceIds = (core.sql.q('SELECT id FROM faces WHERE person_id = ? OR suggested_person_id = ?').all(id, id) as { id: number }[]).map((r) => r.id)
  const name = (core.sql.q('SELECT name FROM people WHERE id = ?').get(id) as { name: string } | undefined)?.name
  if (!name) throw new RpcError('NOT_FOUND', 'person not found')
  await correction(`Delete “${name}”`, faceIds, [id], () => {
    const t = now()
    core.sql
      .q(
        `UPDATE faces SET person_id = NULL, suggested_person_id = NULL, assignment = 'none', match_score = NULL, updated_at = ? WHERE person_id = ? OR suggested_person_id = ?`
      )
      .run(t, id, id)
    core.sql.q('DELETE FROM people WHERE id = ?').run(id)
    return { reopened: faceIds }
  })
}

export async function updatePerson(id: number, p: { name?: string; birthDate?: string | null; hidden?: boolean; coverFaceId?: number | null }): Promise<void> {
  const before = core.sql.q('SELECT * FROM people WHERE id = ?').get(id) as PersonRow | undefined
  if (!before) throw new RpcError('NOT_FOUND', 'person not found')
  if (p.coverFaceId && !core.sql.q('SELECT 1 FROM faces WHERE id = ? AND person_id = ?').get(p.coverFaceId, id))
    throw new RpcError('VALIDATION', 'cover face must belong to the person')
  const apply = (row: Pick<PersonRow, 'name' | 'birth_date' | 'hidden' | 'cover_face_id'>) => {
    core.sql
      .q('UPDATE people SET name = ?, name_fold = ?, birth_date = ?, hidden = ?, cover_face_id = ?, updated_at = ? WHERE id = ?')
      .run(row.name, fold(row.name), row.birth_date, row.hidden, row.cover_face_id, now(), id)
    if (row.name !== before.name || p.name !== undefined) {
      core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT photo_id FROM photo_people WHERE person_id = ?').run(id)
    }
  }
  const next = {
    name: p.name?.normalize('NFC').trim() ?? before.name,
    birth_date: p.birthDate === undefined ? before.birth_date : p.birthDate,
    hidden: p.hidden === undefined ? before.hidden : p.hidden ? 1 : 0,
    cover_face_id: p.coverFaceId === undefined ? before.cover_face_id : p.coverFaceId
  }
  apply(next)
  const photos = () => (core.sql.q('SELECT photo_id AS id FROM photo_people WHERE person_id = ?').all(id) as { id: number }[]).map((r) => r.id)
  const after = async () => {
    if (next.name !== before.name) faceRegionsChanged(photos())
    announce([], next.name !== before.name || next.hidden !== before.hidden)
  }
  await after()
  pushUndo({
    label: next.name !== before.name ? `Rename “${before.name}”` : 'Edit person',
    undo: async () => {
      apply(before)
      await after()
    },
    redo: async () => {
      apply(next)
      await after()
    }
  })
}
