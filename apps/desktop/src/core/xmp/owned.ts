import type { Flag } from '@shared/types'
import { OWNED_FIELDS, type Owned, type OwnedField, type OwnedTags, type OwnedValue } from '@shared/xmp-owned'
import { EMPTY_EVENT_DETAILS, countryFromTags, normCast, normCountry } from '@shared/event-details'
import { core } from '../ctx'
import { SEP, assignTags, recountTags, unassignTags, type AssignSource } from '../tags/model'
import { planKeywords, tagIdsForPlan } from '../tags/keywords'
import { notifyOrganize } from '../tags-api'
import { mapLabel } from '../tasks/media-tasks'
import { loadXmpState } from './state'
import { readDetails, writeDetails } from '../shows/store'

/**
 * Sidecar data safety (META-06) and source differences (META-02): normalised values of the fields CK owns in the
 * sidecar, the per-photo three-way merge state (`xmp_state`: sidecar and catalog values at the last reconcile) and
 * conflicts (`xmp_conflicts`). A field is only written when CK changed it since the last reconcile; a field another
 * app changed while CK did not is adopted into the catalog; a field both changed is a conflict and stays untouched in
 * the sidecar until the user resolves it.
 */

/**
 * cat_base marker (RATE-02): label names changed; holds the name the sidecar label had under the old names. The next
 * write rewrites the label with the new name while the sidecar still holds that name (otherwise the normal merge runs).
 */
type CatBase = Owned & { relabel?: string }

/** Labelled photos whose sidecar label must be rewritten after a label-name change (`prev`: the old names). */
export function markRelabel(prev: Record<string, string>): number[] {
  const rows = core.sql.all<{ photo_id: number; label: string | null }>(
    `SELECT s.photo_id, json_extract(s.file_base, '$.label') label FROM xmp_state s JOIN photos p ON p.id = s.photo_id
     WHERE p.color_label IS NOT NULL AND s.cat_base IS NOT NULL AND s.file_base IS NOT NULL`
  )
  // Renamed twice before a write: the sidecar still holds the first old name.
  const q = core.sql.q(`UPDATE xmp_state SET cat_base = json_set(cat_base, '$.relabel', COALESCE(json_extract(cat_base, '$.relabel'), ?)) WHERE photo_id = ?`)
  for (const r of rows) q.run(r.label ? (prev[r.label] ?? r.label) : '', r.photo_id)
  return rows.map((r) => r.photo_id)
}

const COLOR_LABELS = ['red', 'yellow', 'green', 'blue', 'purple']

/** Rating + flag as one comparable value ('reject' keeps no stars: rejected photos are written as Rating −1). */
export function ratingCode(rating: number, flag: Flag | null): string {
  if (flag === 'reject') return 'reject'
  return flag === 'pick' ? `${rating}:pick` : String(rating)
}

const text = (s: string | null): string | null => s?.trim() || null
const keywordPaths = (keywords: string[], hierarchical: string[]): string[] =>
  planKeywords(keywords, hierarchical)
    .paths.map((p) => p.join(SEP))
    .sort()
export const sameValue = (a: OwnedValue | undefined, b: OwnedValue | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const isEmpty = (v: OwnedValue): boolean => v === null || v === '0' || (Array.isArray(v) && !v.length)

/** Normalised values of one metadata source (label names mapped with the configured names). */
export function ownedFromFile(o: OwnedTags): Owned {
  const reject = o.rating === -1 || o.pick === 1
  return {
    rating: ratingCode(o.rating && o.rating > 0 ? o.rating : 0, reject ? 'reject' : o.pick === 3 ? 'pick' : null),
    // Names that map to no colour (e.g. Bridge "Approved") are kept verbatim so they compare and display as-is.
    label: o.label ? (mapLabel(o.label) ?? o.label) : null,
    title: text(o.title),
    caption: text(o.caption),
    creator: text(o.creator),
    copyright: text(o.copyright),
    keywords: keywordPaths(o.keywords, o.hierarchical),
    event_name: text(o.event),
    event_cast: normCast(o.cast),
    event_venue: text(o.venue),
    event_city: text(o.city),
    event_country: countryFromTags(o.country, o.countryCode)
  }
}

/** The catalog's values of the owned fields (exportable accepted tags only, as written). */
export function ownedFromCatalog(photoId: number): Owned | null {
  const l = loadXmpState(core.sql.db, photoId)
  if (!l) return null
  const s = l.state
  return {
    rating: ratingCode(s.rating, s.flag),
    label: s.label,
    title: text(s.title),
    caption: text(s.caption),
    creator: text(s.creator),
    copyright: text(s.copyright),
    keywords: keywordPaths(
      [],
      s.tags.map((t) => t.join(SEP))
    ),
    event_name: text(s.event.name),
    event_cast: normCast(s.event.cast),
    event_venue: text(s.event.venue),
    event_city: text(s.event.city),
    event_country: normCountry(s.event.country)
  }
}

interface StateRow {
  file_base: string | null
  cat_base: string | null
  embedded: string | null
  sidecar: string | null
  regions: number
}

export interface MergeState {
  fileBase: Owned | null
  catBase: Owned | null
  embedded: Owned | null
  sidecar: Owned | null
  /** CK wrote RegionInfo into the sidecar (FACE-14). */
  regions: boolean
}

const parse = (s: string | null): Owned | null => (s ? (JSON.parse(s) as Owned) : null)

export function mergeState(photoId: number): MergeState {
  const r = core.sql.get<StateRow>('SELECT file_base, cat_base, embedded, sidecar, regions FROM xmp_state WHERE photo_id = ?', photoId)
  return {
    fileBase: parse(r?.file_base ?? null),
    catBase: parse(r?.cat_base ?? null),
    embedded: parse(r?.embedded ?? null),
    sidecar: parse(r?.sidecar ?? null),
    regions: !!r?.regions
  }
}

export function saveBases(photoId: number, fileBase: Owned | null, catBase: Owned | null): void {
  core.sql
    .q(
      `INSERT INTO xmp_state(photo_id, file_base, cat_base, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(photo_id) DO UPDATE SET file_base = excluded.file_base, cat_base = excluded.cat_base, updated_at = excluded.updated_at`
    )
    .run(photoId, fileBase && JSON.stringify(fileBase), catBase && JSON.stringify(catBase), Date.now())
}

/** Per-source values from the latest metadata read (META-02). */
export function saveSources(photoId: number, embedded: Owned, sidecar: Owned | null): void {
  core.sql
    .q(
      `INSERT INTO xmp_state(photo_id, embedded, sidecar, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(photo_id) DO UPDATE SET embedded = excluded.embedded, sidecar = excluded.sidecar, updated_at = excluded.updated_at`
    )
    .run(photoId, JSON.stringify(embedded), sidecar && JSON.stringify(sidecar), Date.now())
}

export function setRegionsWritten(photoId: number, written: boolean): void {
  core.sql
    .q(
      `INSERT INTO xmp_state(photo_id, regions, updated_at) VALUES (?,?,?)
       ON CONFLICT(photo_id) DO UPDATE SET regions = excluded.regions, updated_at = excluded.updated_at`
    )
    .run(photoId, written ? 1 : 0, Date.now())
}

export interface Conflict {
  field: OwnedField
  ck: OwnedValue
  file: OwnedValue
  at: number
}

export function conflictsOf(photoId: number): Map<OwnedField, Conflict> {
  const rows = core.sql.all<{ field: OwnedField; ck_val: string | null; file_val: string | null; detected_at: number }>(
    'SELECT field, ck_val, file_val, detected_at FROM xmp_conflicts WHERE photo_id = ?',
    photoId
  )
  return new Map(
    rows.map((r) => [
      r.field,
      {
        field: r.field,
        ck: r.ck_val === null ? null : (JSON.parse(r.ck_val) as OwnedValue),
        file: r.file_val === null ? null : (JSON.parse(r.file_val) as OwnedValue),
        at: r.detected_at
      }
    ])
  )
}

function putConflict(photoId: number, field: OwnedField, ck: OwnedValue, file: OwnedValue): void {
  core.sql
    .q(
      `INSERT INTO xmp_conflicts(photo_id, field, ck_val, file_val, detected_at) VALUES (?,?,?,?,?)
       ON CONFLICT(photo_id, field) DO UPDATE SET ck_val = excluded.ck_val, file_val = excluded.file_val`
    )
    .run(photoId, field, JSON.stringify(ck), JSON.stringify(file), Date.now())
}

const clearConflict = (photoId: number, field: OwnedField) => core.sql.q('DELETE FROM xmp_conflicts WHERE photo_id = ? AND field = ?').run(photoId, field)

export function clearAllConflicts(photoId: number): void {
  core.sql.q('DELETE FROM xmp_conflicts WHERE photo_id = ?').run(photoId)
}

export function clearConflicts(photoId: number, fields: OwnedField[]): void {
  core.sql.q('DELETE FROM xmp_conflicts WHERE photo_id = ? AND field IN (SELECT value FROM json_each(?))').run(photoId, JSON.stringify(fields))
}

/** Exportable accepted tag ids of a photo (the set written as keywords). */
function exportableTagIds(photoId: number): number[] {
  return core.sql.col(
    `SELECT pt.tag_id FROM photo_tags pt WHERE pt.photo_id = ? AND pt.status = 'accepted'
       AND NOT EXISTS (SELECT 1 FROM tag_closure c JOIN tags a ON a.id = c.ancestor_id WHERE c.descendant_id = pt.tag_id AND a.exportable = 0)`,
    photoId
  )
}

/** Make the photo's exportable keywords exactly `paths` (ancestors of wanted tags are kept). */
function setKeywords(photoId: number, paths: string[], source: AssignSource): void {
  const db = core.sql.db
  const want = tagIdsForPlan(db, { paths: paths.map((p) => p.split(SEP)) })
  const keep = new Set([
    ...want,
    ...core.sql.col(`SELECT ancestor_id FROM tag_closure WHERE descendant_id IN (SELECT value FROM json_each(?))`, JSON.stringify(want))
  ])
  const have = exportableTagIds(photoId)
  const add = want.filter((id) => !have.includes(id))
  const del = have.filter((id) => !keep.has(id))
  if (!add.length && !del.length) return
  assignTags(db, [photoId], add, source)
  unassignTags(db, [photoId], del)
  recountTags(db, [...add, ...del])
  notifyOrganize('tags')
}

const TEXT_COLUMN = { title: 'title', caption: 'caption', creator: 'creator', copyright: 'copyright' } as const
const EVENT_KEY = { event_name: 'name', event_venue: 'venue', event_city: 'city', event_country: 'country' } as const

/**
 * Store a normalised value in the catalog. Returns false when the catalog cannot represent it (a label name that
 * maps to no colour). `userEdit` counts it as an edit (user_rev) so the sidecar sync writes it.
 */
export function applyToCatalog(photoId: number, field: OwnedField, value: OwnedValue, userEdit: boolean): boolean {
  const rev = userEdit ? ', user_rev = user_rev + 1' : ''
  const now = Date.now()
  switch (field) {
    case 'rating': {
      const v = String(value ?? '0')
      if (v === 'reject') core.sql.q(`UPDATE photos SET flag = 'reject', updated_at = ?${rev} WHERE id = ?`).run(now, photoId)
      else {
        const [stars, flag] = v.split(':')
        core.sql
          .q(`UPDATE photos SET rating = ?, flag = ?, updated_at = ?${rev} WHERE id = ?`)
          .run(Math.max(0, Math.min(5, Number(stars) || 0)), flag === 'pick' ? 'pick' : null, now, photoId)
      }
      return true
    }
    case 'label':
      if (value !== null && !COLOR_LABELS.includes(String(value))) return false
      core.sql.q(`UPDATE photos SET color_label = ?, updated_at = ?${rev} WHERE id = ?`).run(value, now, photoId)
      return true
    case 'keywords':
      setKeywords(photoId, Array.isArray(value) ? value : [], userEdit ? 'user' : 'xmp')
      if (userEdit) core.sql.q(`UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id = ?`).run(now, photoId)
      return true
    case 'event_name':
    case 'event_cast':
    case 'event_venue':
    case 'event_city':
    case 'event_country': {
      const cur = readDetails(core.sql.db, photoId) ?? EMPTY_EVENT_DETAILS
      const v = value ?? null
      const next =
        field === 'event_cast'
          ? { ...cur, cast: normCast(Array.isArray(v) ? v : []) }
          : { ...cur, [EVENT_KEY[field]]: field === 'event_country' ? normCountry(typeof v === 'string' ? v : null) : typeof v === 'string' ? text(v) : null }
      writeDetails(core.sql.db, photoId, next, now)
      core.sql.q(`UPDATE photos SET updated_at = ?${rev} WHERE id = ?`).run(now, photoId)
      return true
    }
    default:
      core.sql.q(`UPDATE photos SET ${TEXT_COLUMN[field]} = ?, updated_at = ?${rev} WHERE id = ?`).run(typeof value === 'string' ? value : null, now, photoId)
      return true
  }
}

export interface ReconcileResult {
  /** Fields whose catalog value must be written to the sidecar now (write mode). */
  write: Set<OwnedField>
  fileBase: Owned
  catBase: Owned
  /** The catalog adopted values another app wrote. */
  adopted: boolean
  conflicts: number
}

/**
 * Three-way merge of the sidecar's current values (`file`) with the catalog against the last reconciled state.
 * `read`: after a metadata read (adopts external edits, records conflicts, never writes).
 * `write`: before a sidecar write; `seen` = the sidecar is unchanged since CK last wrote/scanned it, used when no
 * merge state exists yet (catalogs from before META-06).
 */
export function reconcile(photoId: number, file: Owned, mode: 'read' | 'write', seen = false): ReconcileResult | null {
  const st = mergeState(photoId)
  const cat = ownedFromCatalog(photoId)
  if (!cat) return null
  const dirty = !!core.sql.val('SELECT 1 FROM photos WHERE id = ? AND xmp_synced_rev < user_rev', photoId)
  const pending = conflictsOf(photoId)
  const known = st.fileBase && st.catBase ? { file: st.fileBase, cat: st.catBase as CatBase } : null
  const fileBase = { ...file }
  const catBase: CatBase = { ...cat }
  const out: ReconcileResult = { write: new Set(), fileBase, catBase, adopted: false, conflicts: 0 }
  for (const f of OWNED_FIELDS) {
    const fv = file[f]
    const cv = cat[f]
    const relabel = f === 'label' && !pending.has(f) ? known?.cat.relabel : undefined
    // Label names changed (RATE-02) and the sidecar still holds the last reconciled label: rewrite it with the new name.
    if (
      known &&
      relabel !== undefined &&
      (sameValue(fv, known.file.label) || (typeof fv === 'string' && fv.trim().toLowerCase() === relabel.trim().toLowerCase()))
    ) {
      if (mode === 'write') {
        out.write.add(f)
        fileBase[f] = cv
      } else {
        fileBase[f] = known.file.label
        catBase[f] = known.cat.label
        catBase.relabel = relabel
      }
      continue
    }
    if (sameValue(fv, cv)) {
      if (pending.has(f)) clearConflict(photoId, f)
      continue
    }
    if (pending.has(f)) {
      putConflict(photoId, f, cv, fv)
      out.conflicts++
      continue
    }
    let fileChanged: boolean
    let catChanged: boolean
    if (known) {
      fileChanged = !sameValue(fv, known.file[f])
      catChanged = !sameValue(cv, known.cat[f])
    } else if (mode === 'read') {
      // First read with merge tracking: the values now are the base. A differing field with an unsynced CK edit may
      // have been changed by either side; which one is unknown, so it is a conflict.
      fileChanged = dirty
      catChanged = dirty
    } else {
      fileChanged = !seen && !isEmpty(fv)
      catChanged = true
    }
    if (!fileChanged) {
      if (!catChanged) continue
      if (mode === 'write') {
        out.write.add(f)
        fileBase[f] = cv
      } else {
        // CK edit not written yet: keep a base that differs from the catalog so the next write includes it.
        catBase[f] = known ? known.cat[f] : fv
      }
      continue
    }
    if (!catChanged) {
      // Another app changed it, CK did not: the catalog follows the file.
      if (applyToCatalog(photoId, f, fv, false)) {
        out.adopted = true
        catBase[f] = fv
      }
      continue
    }
    putConflict(photoId, f, cv, fv)
    out.conflicts++
  }
  return out
}

/** Every photo with a pending conflict, optionally limited to `ids`. */
export function conflictPhotoIds(ids?: number[]): number[] {
  if (!ids) return core.sql.col('SELECT DISTINCT photo_id FROM xmp_conflicts ORDER BY photo_id')
  return core.sql.col('SELECT DISTINCT photo_id FROM xmp_conflicts WHERE photo_id IN (SELECT value FROM json_each(?)) ORDER BY photo_id', JSON.stringify(ids))
}

export type Resolution = 'keep' | 'file' | 'merge' | 'embedded'

/**
 * Resolve one field of one photo: `keep` the CK value (written over the file's), use the `file` value (catalog
 * follows the sidecar), `merge` keywords (union, written), or use the `embedded` value (META-02, written).
 * Returns true when the sidecar must be rewritten.
 */
export function resolveField(photoId: number, field: OwnedField, action: Resolution): boolean {
  const st = mergeState(photoId)
  const conflict = conflictsOf(photoId).get(field)
  const cat = ownedFromCatalog(photoId)
  if (!cat) return false
  const fileNow = conflict ? conflict.file : (st.sidecar?.[field] ?? null)
  let value: OwnedValue
  if (action === 'keep') value = cat[field]
  else if (action === 'file') value = fileNow
  else if (action === 'merge') {
    if (field !== 'keywords') return false
    const a = Array.isArray(cat.keywords) ? cat.keywords : []
    const b = Array.isArray(fileNow) ? fileNow : []
    value = [...new Set([...a, ...b])].sort()
  } else {
    if (!st.embedded) return false
    value = st.embedded[field]
  }
  if (!conflict && action !== 'embedded') return false
  if (!sameValue(value, cat[field])) applyToCatalog(photoId, field, value, false)
  const catAfter = ownedFromCatalog(photoId)![field]
  const fileBase = { ...(st.fileBase ?? st.sidecar ?? cat), [field]: fileNow }
  // A base equal to the file value but different from the catalog makes the next sync write the catalog value.
  const catBase = { ...(st.catBase ?? cat), [field]: action === 'file' || sameValue(catAfter, fileNow) ? catAfter : fileNow }
  core.sql.tx(() => {
    saveBases(photoId, fileBase, catBase)
    clearConflict(photoId, field)
  })
  return action !== 'file' && !sameValue(catAfter, fileNow)
}

/** Fields where embedded and sidecar values both exist and differ (the sidecar wins; META-02). */
export function sourceDifferences(st: MergeState): { field: OwnedField; embedded: OwnedValue; sidecar: OwnedValue }[] {
  const { embedded, sidecar } = st
  if (!embedded || !sidecar) return []
  return OWNED_FIELDS.filter((f) => !isEmpty(embedded[f]) && !isEmpty(sidecar[f]) && !sameValue(embedded[f], sidecar[f])).map((f) => ({
    field: f,
    embedded: embedded[f],
    sidecar: sidecar[f]
  }))
}
