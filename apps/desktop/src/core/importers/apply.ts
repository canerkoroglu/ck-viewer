import { createHash } from 'node:crypto'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import type { ImportOptions, ImportResultStats } from '@shared/contract/importers'
import type { ColorLabel } from '@shared/types'
import { core } from '../ctx'
import { afterUserChange } from '../mutate'
import { chunks, qs } from '../util'
import { pathKey, reorientBox, type SourceCollection } from './model'
import type { ImportPlan, PlanItem } from './plan'

/** Catalog write APIs owned by the organize and faces slices (injected so the pipeline is testable in isolation). */
export interface ImportSinks {
  ensureTagPath(segments: string[], kind?: 'user' | 'imported'): number
  assignTags(photoIds: number[], tagIds: number[], source: 'user' | 'xmp' | 'iptc' | 'import'): void
  createAlbum(name: string, parentId?: number | null, source?: string): number
  createAlbumFolder(name: string, parentId?: number | null, source?: string): number
  addToAlbum(albumId: number, photoIds: number[]): void
  seedNamedFaces(photoId: number, regions: { name: string | null; x: number; y: number; w: number; h: number }[]): void
  refreshFaceCounts(photoIds: number[], personIds: number[]): void
}

interface UserRow {
  id: number
  rating: number
  color_label: ColorLabel | null
  flag: 'pick' | 'reject' | null
  title: string | null
  caption: string | null
}

interface PhotoTagRow {
  photo_id: number
  tag_id: number
  status: string
  source: string
  confidence: number | null
  model_id: string | null
  created_at: number
}

interface FaceState {
  id: number
  person_id: number | null
  assignment: string
  imported_name: string | null
  suggested_person_id: number | null
  match_score: number | null
}

/** Everything one application of a plan changed — enough to revert it exactly. Filled incrementally so a failed run can still be undone. */
export interface AppliedRecord {
  prevUser: UserRow[]
  addedTags: [photoId: number, tagId: number][]
  /** Pre-existing suggested/rejected rows that assignTags upgraded to accepted. */
  replacedTags: PhotoTagRow[]
  createdTags: number[]
  createdAlbums: number[]
  addedAlbumItems: [albumId: number, photoId: number][]
  createdFaces: number[]
  /** Pre-existing faces that seeding merged a name into. */
  changedFaces: FaceState[]
  createdPeople: number[]
  touched: Set<number>
  stats: ImportResultStats
}

export function emptyRecord(): AppliedRecord {
  return {
    prevUser: [],
    addedTags: [],
    replacedTags: [],
    createdTags: [],
    createdAlbums: [],
    addedAlbumItems: [],
    createdFaces: [],
    changedFaces: [],
    createdPeople: [],
    touched: new Set(),
    stats: {
      photosUpdated: 0,
      ratings: 0,
      labels: 0,
      flags: 0,
      text: 0,
      tagsCreated: 0,
      tagsAssigned: 0,
      albumsCreated: 0,
      albumItems: 0,
      faces: 0,
      peopleCreated: 0
    }
  }
}

/** JSON for `import_runs.applied_json`, so a run can be undone after a restart (LIB-14). */
export function serializeRecord(rec: AppliedRecord): string {
  return JSON.stringify({ ...rec, touched: [...rec.touched] })
}

/** Inverse of `serializeRecord`; null for a missing or unreadable record. */
export function parseRecord(json: string | null): AppliedRecord | null {
  if (!json) return null
  try {
    // Written only by serializeRecord in this module (same shape, `touched` as an array).
    const raw = JSON.parse(json) as Omit<AppliedRecord, 'touched'> & { touched: number[] }
    return { ...emptyRecord(), ...raw, touched: new Set(raw.touched) }
  } catch {
    return null
  }
}

export type Progress = (done: number, total: number, message: string) => void

const CHUNK = 400
const LIBRARY_FOLDER: Record<'lightroom' | 'digikam', string> = { lightroom: 'Imported from Lightroom', digikam: 'Imported from digiKam' }
type IdTable = 'tags' | 'faces' | 'people' | 'albums'
const maxId = (table: IdTable): number => core.sql.val(`SELECT coalesce(max(id), 0) AS m FROM ${table}`) ?? 0
/** Rows created since `maxId(table)` returned `after` (ids are monotonic). */
const idsAfter = (table: Exclude<IdTable, 'faces'>, after: number): number[] => core.sql.col(`SELECT id FROM ${table} WHERE id > ? ORDER BY id`, after)

/**
 * Apply a plan to the catalog in batches. `rec` accumulates what changed (also on failure). `between` runs after each
 * batch (job-center pause/cancel: it may wait, or throw to stop with everything so far recorded in `rec`).
 */
export async function applyPlan(
  plan: ImportPlan,
  opts: ImportOptions,
  sinks: ImportSinks,
  rec: AppliedRecord,
  progress: Progress,
  between?: () => Promise<void>
): Promise<void> {
  const { items, catalog } = plan
  const total = items.length
  try {
    const tagOf = opts.keywords ? ensureKeywordTags(plan, sinks, rec) : new Map<number, number>()
    progress(0, total, 'Applying…')
    let done = 0
    for (const batch of chunks(items, CHUNK)) {
      // A failing batch rolls back as a whole; anything it recorded in `rec` is then a no-op to revert.
      core.sql.tx(() => {
        const bumped = new Set<number>()
        if (opts.metadata) applyUserFields(batch, opts.overwrite, rec, bumped)
        if (opts.keywords && tagOf.size) applyKeywords(batch, tagOf, sinks, rec)
        if (opts.faces) applyFaces(batch, sinks, rec)
        const now = Date.now()
        const bump = core.sql.q(`UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?`)
        for (const { photo } of batch) if (rec.touched.has(photo.id) && !bumped.has(photo.id)) bump.run(now, photo.id)
      })
      done += batch.length
      progress(done, total, `Applying… ${done.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`)
      await yieldLoop()
      await between?.()
    }
    if (opts.collections && catalog.collections.length) {
      progress(done, total, 'Creating albums…')
      core.sql.tx(() => applyCollections(plan, sinks, rec))
    }
  } finally {
    rec.stats.photosUpdated = rec.touched.size
    await afterUserChange([...rec.touched])
  }
}

function applyUserFields(batch: PlanItem[], overwrite: boolean, rec: AppliedRecord, bumped: Set<number>): void {
  const ids = batch.map((i) => i.photo.id)
  const current = new Map(
    core.sql.db
      .prepare<unknown[], UserRow>(`SELECT id, rating, color_label, flag, title, caption FROM photos WHERE id IN (${qs(ids.length)})`)
      .all(...ids)
      .map((r) => [r.id, r])
  )
  const upd = core.sql.q(
    `UPDATE photos SET rating = ?, color_label = ?, flag = ?, title = ?, caption = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?`
  )
  const now = Date.now()
  for (const { src, photo } of batch) {
    const cur = current.get(photo.id)
    if (!cur) continue
    const next = { ...cur }
    const take = <K extends 'rating' | 'color_label' | 'flag' | 'title' | 'caption'>(
      k: K,
      v: UserRow[K] | null,
      empty: boolean,
      stat: 'ratings' | 'labels' | 'flags' | 'text'
    ) => {
      if (v === null || v === cur[k] || !(empty || overwrite)) return
      next[k] = v
      rec.stats[stat]++
    }
    take('rating', src.rating, !cur.rating, 'ratings')
    take('color_label', src.label, cur.color_label === null, 'labels')
    take('flag', src.flag, cur.flag === null, 'flags')
    take('title', src.title, !cur.title, 'text')
    take('caption', src.caption, !cur.caption, 'text')
    if (
      next.rating === cur.rating &&
      next.color_label === cur.color_label &&
      next.flag === cur.flag &&
      next.title === cur.title &&
      next.caption === cur.caption
    )
      continue
    rec.prevUser.push(cur)
    upd.run(next.rating, next.color_label, next.flag, next.title, next.caption, now, photo.id)
    rec.touched.add(photo.id)
    bumped.add(photo.id)
  }
}

/** Create (or find) a tag for every keyword used by a matched photo; returns source keyword id → tag id. */
function ensureKeywordTags(plan: ImportPlan, sinks: ImportSinks, rec: AppliedRecord): Map<number, number> {
  const used = new Set<number>()
  for (const { src } of plan.items) for (const k of src.keywords) used.add(k)
  const out = new Map<number, number>()
  if (!used.size) return out
  core.sql.tx(() => {
    const before = maxId('tags')
    for (const id of used) {
      const segments: string[] = []
      for (let k = plan.catalog.keywords.get(id), n = 0; k && n < 64; k = k.parent !== null ? plan.catalog.keywords.get(k.parent) : undefined, n++)
        segments.unshift(k.name)
      if (segments.length) out.set(id, sinks.ensureTagPath(segments, 'imported'))
    }
    const created = idsAfter('tags', before)
    rec.createdTags.push(...created)
    rec.stats.tagsCreated += created.length
  })
  return out
}

function applyKeywords(batch: PlanItem[], tagOf: Map<number, number>, sinks: ImportSinks, rec: AppliedRecord): void {
  const ids = batch.map((i) => i.photo.id)
  const existing = new Map<string, PhotoTagRow>()
  for (const r of core.sql.db
    .prepare<unknown[], PhotoTagRow>(
      `SELECT photo_id, tag_id, status, source, confidence, model_id, created_at FROM photo_tags WHERE photo_id IN (${qs(ids.length)})`
    )
    .all(...ids))
    existing.set(`${r.photo_id}:${r.tag_id}`, r)
  const byTag = new Map<number, number[]>()
  for (const { src, photo } of batch) {
    for (const k of src.keywords) {
      const tag = tagOf.get(k)
      if (tag === undefined) continue
      const prev = existing.get(`${photo.id}:${tag}`)
      if (prev?.status === 'accepted') continue
      if (prev) rec.replacedTags.push(prev)
      else rec.addedTags.push([photo.id, tag])
      existing.set(`${photo.id}:${tag}`, {
        ...(prev ?? { photo_id: photo.id, tag_id: tag, confidence: null, model_id: null, created_at: 0 }),
        status: 'accepted',
        source: 'import'
      })
      const list = byTag.get(tag)
      if (list) list.push(photo.id)
      else byTag.set(tag, [photo.id])
      rec.touched.add(photo.id)
      rec.stats.tagsAssigned++
    }
  }
  for (const [tag, photoIds] of byTag) sinks.assignTags(photoIds, [tag], 'import')
}

function applyFaces(batch: PlanItem[], sinks: ImportSinks, rec: AppliedRecord): void {
  const withFaces = batch.filter((i) => i.src.faces.length)
  if (!withFaces.length) return
  const ids = withFaces.map((i) => i.photo.id)
  const faceStmt = core.sql.db.prepare<unknown[], FaceState>(
    `SELECT id, person_id, assignment, imported_name, suggested_person_id, match_score FROM faces WHERE photo_id IN (${qs(ids.length)})`
  )
  const before = new Map(faceStmt.all(...ids).map((f) => [f.id, f]))
  const maxFace = maxId('faces')
  const maxPerson = maxId('people')
  for (const { src, photo } of withFaces) {
    // Source boxes are in the source app's display orientation; CK faces are in this photo's display orientation.
    const regions = src.faces.map((f) => ({ name: f.name, ...reorientBox(f.box, f.orientation, photo.orientation) })).filter((r) => r.w > 0 && r.h > 0)
    if (!regions.length) continue
    sinks.seedNamedFaces(photo.id, regions)
    rec.touched.add(photo.id)
  }
  for (const f of faceStmt.all(...ids)) {
    if (f.id > maxFace) {
      rec.createdFaces.push(f.id)
      rec.stats.faces++
      continue
    }
    const b = before.get(f.id)
    if (b && (b.person_id !== f.person_id || b.assignment !== f.assignment || b.imported_name !== f.imported_name)) {
      rec.changedFaces.push(b)
      rec.stats.faces++
    }
  }
  const people = idsAfter('people', maxPerson)
  rec.createdPeople.push(...people)
  rec.stats.peopleCreated += people.length
}

function applyCollections(plan: ImportPlan, sinks: ImportSinks, rec: AppliedRecord): void {
  const kind = plan.catalog.kind
  const photoOf = new Map(plan.items.map((i) => [i.src.id, i.photo.id]))
  const byId = new Map(plan.catalog.collections.map((c) => [c.id, c]))
  const catKey = createHash('sha1').update(pathKey(plan.catalog.path)).digest('hex').slice(0, 12)
  const before = maxId('albums')
  const findBySource = core.sql.q<{ id: number }>(`SELECT id FROM albums WHERE source = ? AND kind = ? LIMIT 1`)
  const albumIds = new Map<number, number>()
  let root: number | null = null
  const rootFolder = (): number => {
    if (root !== null) return root
    const src = `${kind}:root`
    const hit = findBySource.get(src, 'folder')
    root = hit ? hit.id : sinks.createAlbumFolder(LIBRARY_FOLDER[kind], null, src)
    return root
  }
  const ensure = (c: SourceCollection, depth = 0): number => {
    const known = albumIds.get(c.id)
    if (known !== undefined) return known
    const parentC = c.parent !== null && depth < 32 ? byId.get(c.parent) : undefined
    const parent = parentC ? ensure(parentC, depth + 1) : rootFolder()
    const src = `${kind}:${catKey}:${c.id}`
    const hit = findBySource.get(src, c.kind)
    const id = hit ? hit.id : c.kind === 'folder' ? sinks.createAlbumFolder(c.name, parent, src) : sinks.createAlbum(c.name, parent, src)
    albumIds.set(c.id, id)
    return id
  }
  for (const c of plan.catalog.collections) {
    if (c.kind !== 'album') continue
    const photos = [...new Set(c.images.map((i) => photoOf.get(i)).filter((p): p is number => p !== undefined))]
    if (!photos.length) continue
    const album = ensure(c)
    const have = new Set(core.sql.col('SELECT photo_id FROM album_photos WHERE album_id = ?', album))
    const add = photos.filter((p) => !have.has(p))
    if (!add.length) continue
    sinks.addToAlbum(album, add)
    for (const p of add) rec.addedAlbumItems.push([album, p])
    rec.stats.albumItems += add.length
  }
  const created = idsAfter('albums', before)
  rec.createdAlbums.push(...created)
  rec.stats.albumsCreated += created.length
}

/** Revert everything `rec` recorded, newest objects first. */
export async function revertApplied(rec: AppliedRecord, sinks: ImportSinks): Promise<void> {
  const touched = [...rec.touched]
  core.sql.tx(() => {
    const now = Date.now()
    const restore = core.sql.q(
      `UPDATE photos SET rating = ?, color_label = ?, flag = ?, title = ?, caption = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?`
    )
    for (const r of rec.prevUser) restore.run(r.rating, r.color_label, r.flag, r.title, r.caption, now, r.id)

    const delPair = core.sql.q(`DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ?`)
    for (const [p, t] of rec.addedTags) delPair.run(p, t)
    const insPair = core.sql.q(`INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?,?,?,?,?,?)`)
    for (const r of rec.replacedTags) {
      delPair.run(r.photo_id, r.tag_id)
      insPair.run(r.photo_id, r.tag_id, r.status, r.source, r.confidence, r.model_id, r.created_at)
    }
    const delTag = core.sql.q(
      `DELETE FROM tags WHERE id = ? AND NOT EXISTS (SELECT 1 FROM photo_tags WHERE tag_id = ?) AND NOT EXISTS (SELECT 1 FROM tags c WHERE c.parent_id = ?)`
    )
    for (const id of [...rec.createdTags].reverse()) delTag.run(id, id, id)

    const delItem = core.sql.q(`DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?`)
    for (const [a, p] of rec.addedAlbumItems) delItem.run(a, p)
    const delAlbum = core.sql.q(`DELETE FROM albums WHERE id = ? AND NOT EXISTS (SELECT 1 FROM albums c WHERE c.parent_id = ?)`)
    for (const id of [...rec.createdAlbums].reverse()) delAlbum.run(id, id)

    const personIds = new Set<number>()
    const photoIds = new Set<number>()
    if (rec.createdFaces.length || rec.changedFaces.length) {
      for (const chunk of chunks(rec.createdFaces)) {
        for (const f of core.sql.db
          .prepare<unknown[], { photo_id: number; person_id: number | null }>(`SELECT photo_id, person_id FROM faces WHERE id IN (${qs(chunk.length)})`)
          .all(...chunk)) {
          photoIds.add(f.photo_id)
          if (f.person_id !== null) personIds.add(f.person_id)
        }
        core.sql.db.prepare(`DELETE FROM faces WHERE id IN (${qs(chunk.length)})`).run(...chunk)
      }
      const getFace = core.sql.q<{ photo_id: number; person_id: number | null }>(`SELECT photo_id, person_id FROM faces WHERE id = ?`)
      const resetFace = core.sql.q(
        `UPDATE faces SET person_id = ?, assignment = ?, imported_name = ?, suggested_person_id = ?, match_score = ?, updated_at = ? WHERE id = ?`
      )
      for (const f of rec.changedFaces) {
        const cur = getFace.get(f.id)
        if (!cur) continue
        photoIds.add(cur.photo_id)
        if (cur.person_id !== null) personIds.add(cur.person_id)
        if (f.person_id !== null) personIds.add(f.person_id)
        resetFace.run(f.person_id, f.assignment, f.imported_name, f.suggested_person_id, f.match_score, now, f.id)
      }
      const delPerson = core.sql.q(`DELETE FROM people WHERE id = ? AND NOT EXISTS (SELECT 1 FROM faces WHERE person_id = ? OR suggested_person_id = ?)`)
      for (const id of rec.createdPeople) if (delPerson.run(id, id, id).changes) personIds.delete(id)
      sinks.refreshFaceCounts([...photoIds], [...personIds])
    }

    const bump = core.sql.q(`UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?`)
    const restored = new Set(rec.prevUser.map((r) => r.id))
    for (const id of touched) if (!restored.has(id)) bump.run(now, id)
  })
  if (rec.createdTags.length || rec.addedTags.length || rec.replacedTags.length) core.emit('tags.changed', {})
  if (rec.createdAlbums.length || rec.addedAlbumItems.length) core.emit('albums.changed', {})
  if (rec.createdFaces.length || rec.changedFaces.length) core.emit('people.changed', {})
  await afterUserChange(touched)
}
