import { createHash } from 'node:crypto'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import type { ImportKind, ImportOptions, ImportResultStats } from '@shared/contract/importers'
import { t } from '@shared/i18n'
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
  /** Locations were added or removed (map index, events, geocoding); optional in tests. */
  locationsChanged?(photoIds: number[]): void
}

interface UserRow {
  id: number
  rating: number
  color_label: ColorLabel | null
  flag: 'pick' | 'reject' | null
  title: string | null
  caption: string | null
  /** Absent in records written before favorite/hidden were imported (restore leaves them as they are). */
  favorite?: number
  hidden?: number
}

/** A location the import added to a photo that had none: undo removes it only while it is still this one. */
interface LocationRef {
  photo_id: number
  lat: number
  lon: number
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

/** A row the import created, by id plus its `uuid` (ids are reused after deletes: these tables have no AUTOINCREMENT). */
interface RowRef {
  id: number
  uuid: string
}

/** A face by id plus where it is (faces have no uuid): undo only touches a face still at the same photo and box. */
interface FaceRef {
  id: number
  photo_id: number
  x: number
  y: number
  w: number
  h: number
}

interface FaceState extends FaceRef {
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
  createdTags: RowRef[]
  createdAlbums: RowRef[]
  addedAlbumItems: [albumUuid: string, photoId: number][]
  createdFaces: FaceRef[]
  /** Pre-existing faces that seeding merged a name into (state before the import). */
  changedFaces: FaceState[]
  createdPeople: RowRef[]
  addedLocations: LocationRef[]
  touched: Set<number>
  stats: ImportResultStats
  /** Entries of a record written before rows were identified by uuid/box (raw ids only): undo leaves them in place. */
  legacy: number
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
    addedLocations: [],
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
      peopleCreated: 0,
      favorites: 0,
      hidden: 0,
      locations: 0
    },
    legacy: 0
  }
}

/** JSON for `import_runs.applied_json`, so a run can be undone after a restart (LIB-14). */
export function serializeRecord(rec: AppliedRecord): string {
  return JSON.stringify({ ...rec, touched: [...rec.touched] })
}

/**
 * Inverse of `serializeRecord`; null for a missing or unreadable record. Records from before stable identities stored bare
 * ids for tags/albums/faces/people; those entries are dropped (counted in `legacy`) so undo never deletes or resets a
 * row that merely reuses the id.
 */
export function parseRecord(json: string | null): AppliedRecord | null {
  if (!json) return null
  try {
    // Written only by serializeRecord in this module (same shape, `touched` as an array). Older versions wrote bare ids
    // where `RowRef`s / located faces / album uuids are now, so each entry is checked for the field it must have.
    const raw = JSON.parse(json) as Omit<AppliedRecord, 'touched'> & { touched: number[] }
    const rec: AppliedRecord = { ...emptyRecord(), ...raw, touched: new Set(raw.touched) }
    let legacy = 0
    const keep = <T>(list: T[], ok: (v: T) => boolean): T[] => {
      const out = list.filter(ok)
      legacy += list.length - out.length
      return out
    }
    const hasUuid = (r: RowRef) => typeof r.uuid === 'string'
    rec.createdTags = keep(rec.createdTags, hasUuid)
    rec.createdAlbums = keep(rec.createdAlbums, hasUuid)
    rec.addedAlbumItems = keep(rec.addedAlbumItems, ([album]) => typeof album === 'string')
    rec.createdFaces = keep(rec.createdFaces, (f) => typeof f.photo_id === 'number')
    rec.changedFaces = keep(rec.changedFaces, (f) => typeof f.photo_id === 'number')
    rec.createdPeople = keep(rec.createdPeople, hasUuid)
    rec.legacy = legacy
    return rec
  } catch {
    return null
  }
}

export type Progress = (done: number, total: number, message: string) => void

const CHUNK = 400
const APP_NAME: Record<ImportKind, string> = { lightroom: 'Lightroom', digikam: 'digiKam', applephotos: 'Apple Photos' }
type IdTable = 'tags' | 'faces' | 'people' | 'albums'
const maxId = (table: IdTable): number => core.sql.val(`SELECT coalesce(max(id), 0) AS m FROM ${table}`) ?? 0
/** Rows created since `maxId(table)` returned `after` (ids only grow within one run). */
const refsAfter = (table: Exclude<IdTable, 'faces'>, after: number): RowRef[] =>
  core.sql.all<RowRef>(`SELECT id, uuid FROM ${table} WHERE id > ? ORDER BY id`, after)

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
  const located: number[] = []
  try {
    const tagOf = opts.keywords ? ensureKeywordTags(plan, sinks, rec) : new Map<number, number>()
    progress(0, total, t('core.importers.progress.applying'))
    let done = 0
    for (const batch of chunks(items, CHUNK)) {
      // A failing batch rolls back as a whole; anything it recorded in `rec` is then a no-op to revert.
      core.sql.tx(() => {
        const bumped = new Set<number>()
        if (opts.metadata) applyUserFields(batch, opts.overwrite, rec, bumped)
        if (opts.keywords && tagOf.size) applyKeywords(batch, tagOf, sinks, rec)
        if (opts.faces) applyFaces(batch, sinks, rec)
        if (opts.location) applyLocations(batch, rec, located)
        const now = Date.now()
        const bump = core.sql.q(`UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?`)
        for (const { photo } of batch) if (rec.touched.has(photo.id) && !bumped.has(photo.id)) bump.run(now, photo.id)
      })
      done += batch.length
      progress(done, total, t('core.importers.progress.applyingCount', { done, total }))
      await yieldLoop()
      await between?.()
    }
    if (opts.collections && catalog.collections.length) {
      progress(done, total, t('core.importers.progress.creatingAlbums'))
      core.sql.tx(() => applyCollections(plan, sinks, rec))
    }
  } finally {
    rec.stats.photosUpdated = rec.touched.size
    if (located.length) sinks.locationsChanged?.(located)
    await afterUserChange([...rec.touched])
  }
}

const count = (rec: AppliedRecord, stat: 'favorites' | 'hidden' | 'locations') => (rec.stats[stat] = (rec.stats[stat] ?? 0) + 1)

/** GPS from the source for photos without any location (never replaces one): source 'manual', geocoded later. */
function applyLocations(batch: PlanItem[], rec: AppliedRecord, located: number[]): void {
  const want = batch.filter((i) => i.src.location)
  if (!want.length) return
  const ids = want.map((i) => i.photo.id)
  const has = new Set(
    core.sql.db
      .prepare<unknown[], number>(`SELECT photo_id FROM photo_location WHERE photo_id IN (${qs(ids.length)})`)
      .pluck()
      .all(...ids)
  )
  const gps = new Set(
    core.sql.db
      .prepare<unknown[], number>(`SELECT id FROM photos WHERE has_gps = 1 AND id IN (${qs(ids.length)})`)
      .pluck()
      .all(...ids)
  )
  const ins = core.sql.q(`INSERT INTO photo_location(photo_id, lat, lon, alt, source, geocoded) VALUES (?, ?, ?, NULL, 'manual', 0)`)
  const clearGeo = core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?')
  const geo = core.sql.q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
  const flag = core.sql.q('UPDATE photos SET has_gps = 1 WHERE id = ?')
  const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  for (const { src, photo } of want) {
    const loc = src.location!
    if (has.has(photo.id) || gps.has(photo.id)) continue
    ins.run(photo.id, loc.lat, loc.lon)
    clearGeo.run(photo.id)
    geo.run(photo.id, loc.lat, loc.lat, loc.lon, loc.lon)
    flag.run(photo.id)
    dirty.run(photo.id)
    rec.addedLocations.push({ photo_id: photo.id, lat: loc.lat, lon: loc.lon })
    rec.touched.add(photo.id)
    located.push(photo.id)
    count(rec, 'locations')
  }
}

function applyUserFields(batch: PlanItem[], overwrite: boolean, rec: AppliedRecord, bumped: Set<number>): void {
  const ids = batch.map((i) => i.photo.id)
  const current = new Map(
    core.sql.db
      .prepare<unknown[], UserRow>(`SELECT id, rating, color_label, flag, title, caption, favorite, hidden FROM photos WHERE id IN (${qs(ids.length)})`)
      .all(...ids)
      .map((r) => [r.id, r])
  )
  const upd = core.sql.q(
    `UPDATE photos SET rating = ?, color_label = ?, flag = ?, title = ?, caption = ?, favorite = ?, hidden = ?, user_rev = user_rev + 1, updated_at = ?
     WHERE id = ?`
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
    // Only ever set: a photo that is not a favorite (or not hidden) in the source keeps CK's value.
    if (src.favorite && !cur.favorite) {
      next.favorite = 1
      count(rec, 'favorites')
    }
    if (src.hidden && !cur.hidden) {
      next.hidden = 1
      count(rec, 'hidden')
    }
    if (
      next.rating === cur.rating &&
      next.color_label === cur.color_label &&
      next.flag === cur.flag &&
      next.title === cur.title &&
      next.caption === cur.caption &&
      next.favorite === cur.favorite &&
      next.hidden === cur.hidden
    )
      continue
    rec.prevUser.push(cur)
    upd.run(next.rating, next.color_label, next.flag, next.title, next.caption, next.favorite ?? 0, next.hidden ?? 0, now, photo.id)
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
    const created = refsAfter('tags', before)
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
    `SELECT id, photo_id, x, y, w, h, person_id, assignment, imported_name, suggested_person_id, match_score FROM faces WHERE photo_id IN (${qs(ids.length)})`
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
      rec.createdFaces.push({ id: f.id, photo_id: f.photo_id, x: f.x, y: f.y, w: f.w, h: f.h })
      rec.stats.faces++
      continue
    }
    const b = before.get(f.id)
    if (b && (b.person_id !== f.person_id || b.assignment !== f.assignment || b.imported_name !== f.imported_name)) {
      rec.changedFaces.push(b)
      rec.stats.faces++
    }
  }
  const people = refsAfter('people', maxPerson)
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
  const uuidOf = core.sql.q<{ uuid: string }>(`SELECT uuid FROM albums WHERE id = ?`)
  const albumIds = new Map<number, number>()
  let root: number | null = null
  const rootFolder = (): number => {
    if (root !== null) return root
    const src = `${kind}:root`
    const hit = findBySource.get(src, 'folder')
    root = hit ? hit.id : sinks.createAlbumFolder(t('core.importers.libraryFolder', { app: APP_NAME[kind] }), null, src)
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
    const uuid = uuidOf.get(album)!.uuid // created or found just above in this transaction
    for (const p of add) rec.addedAlbumItems.push([uuid, p])
    rec.stats.albumItems += add.length
  }
  const created = refsAfter('albums', before)
  rec.createdAlbums.push(...created)
  rec.stats.albumsCreated += created.length
}

/**
 * Revert everything `rec` recorded, newest objects first. Created/changed tags, albums, people and faces are matched by
 * uuid (faces: photo + box), so rows that reuse a freed id are never touched. Returns how many recorded rows were left
 * in place: no longer there under that identity, or `rec.legacy` entries recorded with bare ids.
 */
export async function revertApplied(rec: AppliedRecord, sinks: ImportSinks): Promise<number> {
  const touched = [...rec.touched]
  let kept = rec.legacy
  const unlocated: number[] = []
  core.sql.tx(() => {
    const now = Date.now()
    const restore = core.sql.q(
      `UPDATE photos SET rating = ?, color_label = ?, flag = ?, title = ?, caption = ?, favorite = coalesce(?, favorite), hidden = coalesce(?, hidden),
         user_rev = user_rev + 1, updated_at = ? WHERE id = ?`
    )
    for (const r of rec.prevUser) restore.run(r.rating, r.color_label, r.flag, r.title, r.caption, r.favorite ?? null, r.hidden ?? null, now, r.id)

    // Locations the import added, while they are still the imported ones (a later manual edit is kept).
    const delLoc = core.sql.q(`DELETE FROM photo_location WHERE photo_id = ? AND lat = ? AND lon = ? AND source = 'manual'`)
    const delGeo = core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?')
    const noGps = core.sql.q('UPDATE photos SET has_gps = 0 WHERE id = ?')
    const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
    for (const l of rec.addedLocations) {
      if (!delLoc.run(l.photo_id, l.lat, l.lon).changes) {
        kept++
        continue
      }
      delGeo.run(l.photo_id)
      noGps.run(l.photo_id)
      dirty.run(l.photo_id)
      unlocated.push(l.photo_id)
    }

    const delPair = core.sql.q(`DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ?`)
    for (const [p, tagIdOf] of rec.addedTags) delPair.run(p, tagIdOf)
    const insPair = core.sql.q(`INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?,?,?,?,?,?)`)
    for (const r of rec.replacedTags) {
      delPair.run(r.photo_id, r.tag_id)
      insPair.run(r.photo_id, r.tag_id, r.status, r.source, r.confidence, r.model_id, r.created_at)
    }
    const tagId = core.sql.q<{ id: number }>(`SELECT id FROM tags WHERE uuid = ?`)
    const delTag = core.sql.q(
      `DELETE FROM tags WHERE id = ? AND NOT EXISTS (SELECT 1 FROM photo_tags WHERE tag_id = ?) AND NOT EXISTS (SELECT 1 FROM tags c WHERE c.parent_id = ?)`
    )
    for (const tag of [...rec.createdTags].reverse()) {
      const id = tagId.get(tag.uuid)?.id
      if (id === undefined) kept++
      else delTag.run(id, id, id)
    }

    const delItem = core.sql.q(`DELETE FROM album_photos WHERE album_id = (SELECT id FROM albums WHERE uuid = ?) AND photo_id = ?`)
    for (const [a, p] of rec.addedAlbumItems) delItem.run(a, p)
    const albumId = core.sql.q<{ id: number }>(`SELECT id FROM albums WHERE uuid = ?`)
    const delAlbum = core.sql.q(`DELETE FROM albums WHERE id = ? AND NOT EXISTS (SELECT 1 FROM albums c WHERE c.parent_id = ?)`)
    for (const a of [...rec.createdAlbums].reverse()) {
      const id = albumId.get(a.uuid)?.id
      if (id === undefined) kept++
      else delAlbum.run(id, id)
    }

    const personIds = new Set<number>()
    const photoIds = new Set<number>()
    if (rec.createdFaces.length || rec.changedFaces.length) {
      const findFace = core.sql.q<{ photo_id: number; person_id: number | null }>(
        `SELECT photo_id, person_id FROM faces WHERE id = ? AND photo_id = ? AND x = ? AND y = ? AND w = ? AND h = ?`
      )
      const delFace = core.sql.q(`DELETE FROM faces WHERE id = ?`)
      for (const f of rec.createdFaces) {
        const cur = findFace.get(f.id, f.photo_id, f.x, f.y, f.w, f.h)
        if (!cur) {
          kept++
          continue
        }
        photoIds.add(cur.photo_id)
        if (cur.person_id !== null) personIds.add(cur.person_id)
        delFace.run(f.id)
      }
      const resetFace = core.sql.q(
        `UPDATE faces SET person_id = ?, assignment = ?, imported_name = ?, suggested_person_id = ?, match_score = ?, updated_at = ? WHERE id = ?`
      )
      for (const f of rec.changedFaces) {
        const cur = findFace.get(f.id, f.photo_id, f.x, f.y, f.w, f.h)
        if (!cur) {
          kept++
          continue
        }
        photoIds.add(cur.photo_id)
        if (cur.person_id !== null) personIds.add(cur.person_id)
        if (f.person_id !== null) personIds.add(f.person_id)
        resetFace.run(f.person_id, f.assignment, f.imported_name, f.suggested_person_id, f.match_score, now, f.id)
      }
      const personId = core.sql.q<{ id: number }>(`SELECT id FROM people WHERE uuid = ?`)
      const delPerson = core.sql.q(`DELETE FROM people WHERE id = ? AND NOT EXISTS (SELECT 1 FROM faces WHERE person_id = ? OR suggested_person_id = ?)`)
      for (const p of rec.createdPeople) {
        const id = personId.get(p.uuid)?.id
        if (id === undefined) kept++
        else if (delPerson.run(id, id, id).changes) personIds.delete(id)
      }
      sinks.refreshFaceCounts([...photoIds], [...personIds])
    }

    const bump = core.sql.q(`UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?`)
    const restored = new Set(rec.prevUser.map((r) => r.id))
    for (const id of touched) if (!restored.has(id)) bump.run(now, id)
  })
  if (rec.createdTags.length || rec.addedTags.length || rec.replacedTags.length) core.emit('tags.changed', {})
  if (rec.createdAlbums.length || rec.addedAlbumItems.length) core.emit('albums.changed', {})
  if (rec.createdFaces.length || rec.changedFaces.length) core.emit('people.changed', {})
  if (unlocated.length) sinks.locationsChanged?.(unlocated)
  await afterUserChange(touched)
  return kept
}
