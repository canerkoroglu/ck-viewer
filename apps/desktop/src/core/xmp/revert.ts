import { lstat } from 'node:fs/promises'
import { OWNED_FIELDS, ownedFromTags, type OwnedField } from '@shared/xmp-owned'
import type { MetadataRecord } from '../../media/metadata'
import { core } from '../ctx'
import { insideLibraryBundle } from '../protected'
import { locate } from '../photos'
import { enqueue } from '../scheduler'
import { setting } from '../settings'
import { notifyChanged } from '../tasks/media-tasks'
import { clearLocation, revertLocation, setLocation } from '../geo/locations'
import { OWNED_XMP_KEYS, exifDate } from './sidecar'
import { applyToCatalog, clearConflicts, mergeState, ownedFromCatalog, ownedFromFile, sameValue, saveBases } from './owned'

/**
 * "Revert Metadata Change" (META-05): undo the latest sidecar write of a photo from `metadata_journal` — the
 * journaled before-values go back into the sidecar and the catalog. A field is reverted only while the sidecar still
 * holds what CK wrote; a field another app changed since is left alone (META-06).
 */

interface JournalRow {
  id: number
  batch_id: number
  target_path: string
  field: string
  before_val: string | null
  after_val: string | null
  applied_at: number
}

type Group = OwnedField | 'date' | 'location' | string

const plain = (key: string) => key.slice(key.indexOf(':') + 1)
const parse = (v: string | null): unknown => (v === null ? null : JSON.parse(v))
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v))
/** Raw tag equality as read back (GPS numbers may come back rounded). */
const sameRaw = (a: unknown, b: unknown): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : json(a) === json(b))

function groupOf(key: string): Group {
  const owned = OWNED_FIELDS.find((f) => (OWNED_XMP_KEYS[f] as readonly string[]).includes(key))
  if (owned) return owned
  if (key.startsWith('XMP-exif:GPS')) return 'location'
  if (key === 'XMP-exif:DateTimeOriginal') return 'date'
  return key
}

function latestWrite(photoId: number): JournalRow[] {
  const batch = core.sql.val<number>(
    // Face regions are rewritten from the people data, never from the journal: a face-only write is not a revertible batch.
    `SELECT batch_id FROM metadata_journal WHERE photo_id = ? AND target = 'sidecar' AND reverted_at IS NULL AND field <> 'RegionInfo' ORDER BY batch_id DESC, id DESC LIMIT 1`,
    photoId
  )
  if (batch === undefined) return []
  return core.sql.all<JournalRow>(
    `SELECT id, batch_id, target_path, field, before_val, after_val, applied_at FROM metadata_journal
     WHERE photo_id = ? AND batch_id = ? AND target = 'sidecar' AND reverted_at IS NULL AND field <> 'RegionInfo' ORDER BY id`,
    photoId,
    batch
  )
}

/** What a revert of the photo's latest sidecar write would restore (inspector). */
export function revertInfo(photoId: number): { at: number; fields: string[] } | null {
  const rows = latestWrite(photoId)
  if (!rows.length) return null
  return { at: Math.max(...rows.map((r) => r.applied_at)), fields: [...new Set(rows.map((r) => groupOf(r.field)))] }
}

/** 'YYYY:MM:DD HH:MM:SS[±HH:MM]' or ISO → local-as-UTC ms + offset. */
function parseDate(v: unknown): { local: number; offsetMin: number | null } | null {
  const m = typeof v === 'string' ? /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?/.exec(v) : null
  if (!m) return null
  const local = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  if (!m[7]) return { local, offsetMin: null }
  if (m[7] === 'Z') return { local, offsetMin: 0 }
  const z = /([+-])(\d{2}):?(\d{2})/.exec(m[7])!
  return { local, offsetMin: (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) }
}

export interface RevertResult {
  /** Field groups restored. */
  reverted: string[]
  /** Field groups left alone because the sidecar changed since CK wrote them. */
  skipped: string[]
  /** Photo offline, read-only, catalog-only policy, or nothing to revert. */
  unavailable: boolean
}

export async function revertPhoto(photoId: number): Promise<RevertResult> {
  const none: RevertResult = { reverted: [], skipped: [], unavailable: true }
  const rows = latestWrite(photoId)
  const l = locate(photoId)
  if (!rows.length || !l) return none
  const root = core.sql.get<{ read_only: number; status: string; write_policy: string | null }>(
    'SELECT read_only, status, write_policy FROM roots WHERE id = ?',
    l.rootId
  )
  if (
    !root ||
    root.status !== 'online' ||
    root.read_only ||
    insideLibraryBundle(l.path) ||
    (root.write_policy ?? setting('metadata.writePolicy')) !== 'sidecar'
  )
    return none
  const path = rows[0].target_path
  const [cur] = await core.media.call<(MetadataRecord | { error: string })[]>('metadata', { items: [{ path, sidecar: null }] })
  if (!cur || 'error' in cur) return none

  const groups = new Map<Group, JournalRow[]>()
  for (const r of rows) {
    const g = groupOf(r.field)
    groups.set(g, [...(groups.get(g) ?? []), r])
  }
  const overlay = (base: Record<string, unknown>, list: JournalRow[], pick: 'before_val' | 'after_val') => {
    const out = { ...base }
    for (const r of list) {
      const v = parse(r[pick])
      if (v === null) delete out[plain(r.field)]
      else out[plain(r.field)] = v
    }
    return out
  }
  const result: RevertResult = { reverted: [], skipped: [], unavailable: false }
  const applied: JournalRow[] = []
  const tags: Record<string, unknown> = {}
  const curOwned = ownedFromFile(ownedFromTags(cur.raw))
  for (const [g, list] of groups) {
    if ((OWNED_FIELDS as readonly string[]).includes(g)) {
      const f = g as OwnedField
      if (!sameValue(curOwned[f], ownedFromFile(ownedFromTags(overlay(cur.raw, list, 'after_val')))[f])) {
        result.skipped.push(g)
        continue
      }
    } else if (list.some((r) => !sameRaw(cur.raw[plain(r.field)], parse(r.after_val)))) {
      result.skipped.push(g)
      continue
    }
    for (const r of list) {
      const v = parse(r.before_val)
      const d = g === 'date' ? parseDate(v) : null
      tags[r.field] = d ? exifDate(d.local, d.offsetMin) : v
    }
    applied.push(...list)
    result.reverted.push(g)
  }
  if (!applied.length) return result

  await core.media.call('writeSidecar', { path, tags })
  const st = await lstat(path, { bigint: true })
  const before = overlay(cur.raw, applied, 'before_val')
  const beforeOwned = ownedFromFile(ownedFromTags(before))
  const now = Date.now()
  const reverted = new Set(result.reverted)
  const ms = mergeState(photoId)
  // The write created the field in the sidecar (no before-value): the photo's own embedded value applies again (META-02).
  const created = (f: OwnedField) => applied.filter((r) => groupOf(r.field) === f).every((r) => r.before_val === null)
  core.sql.tx(() => {
    for (const f of OWNED_FIELDS) {
      if (!reverted.has(f)) continue
      if (!created(f)) applyToCatalog(photoId, f, beforeOwned[f], false)
      else if (ms.embedded) applyToCatalog(photoId, f, ms.embedded[f], false)
    }
    const date = reverted.has('date') ? parseDate(before.DateTimeOriginal) : null
    if (date)
      core.sql
        .q(`UPDATE photos SET taken_local = ?, taken_offset_min = ?, taken_source = 'user', updated_at = ? WHERE id = ?`)
        .run(date.local, date.offsetMin, now, photoId)
    // CK had set the date: the file's own date comes back with the re-read below.
    else if (reverted.has('date')) core.sql.q(`UPDATE photos SET taken_source = 'exif', updated_at = ? WHERE id = ?`).run(now, photoId)
    core.sql
      .q(`UPDATE files SET size = ?, mtime_ms = ?, ctime_ms = ? WHERE photo_id = ? AND role = 'sidecar_xmp' AND status = 'present'`)
      .run(Number(st.size), Number(st.mtimeNs / 1000000n), Number(st.ctimeNs / 1000000n), photoId)
    const mark = core.sql.q('UPDATE metadata_journal SET reverted_at = ? WHERE id = ?')
    for (const r of applied) mark.run(now, r.id)
    // The revert is itself journaled, so it can be reverted in turn.
    const jr = core.sql.q(
      `INSERT INTO metadata_journal(batch_id, photo_id, target, target_path, field, before_val, after_val, applied_at) VALUES (?,?, 'sidecar', ?,?,?,?,?)`
    )
    for (const [key, value] of Object.entries(tags)) jr.run(now, photoId, path, key, json(cur.raw[plain(key)]), json(value), now)
    // Only the reverted fields get new bases: pending CK edits and external changes of the others stay detectable.
    const catNow = ownedFromCatalog(photoId)
    if (catNow) {
      const fileBase = { ...(ms.fileBase ?? curOwned) }
      const catBase = { ...(ms.catBase ?? catNow) }
      for (const f of OWNED_FIELDS) {
        if (!reverted.has(f)) continue
        fileBase[f] = beforeOwned[f]
        catBase[f] = catNow[f]
      }
      saveBases(photoId, fileBase, catBase)
    }
    clearConflicts(
      photoId,
      [...reverted].filter((g): g is OwnedField => (OWNED_FIELDS as readonly string[]).includes(g))
    )
  })
  if (reverted.has('location')) {
    const lat = typeof before.GPSLatitude === 'number' ? before.GPSLatitude : null
    const lon = typeof before.GPSLongitude === 'number' ? before.GPSLongitude : null
    if (lat !== null && lon !== null) await setLocation([photoId], lat, lon, typeof before.GPSAltitude === 'number' ? before.GPSAltitude : null)
    else {
      const manual = core.sql.get<{ original_lat: number | null }>(
        `SELECT original_lat FROM photo_location WHERE photo_id = ? AND source IN ('manual', 'gpx')`,
        photoId
      )
      if (manual?.original_lat !== null && manual?.original_lat !== undefined) await revertLocation([photoId])
      else if (manual) await clearLocation([photoId])
    }
  }
  // Re-read so dates/locations that came from the file itself, and the per-source values, are current.
  if (reverted.has('date') || reverted.has('location')) enqueue('metadata', [photoId], true)
  notifyChanged([photoId])
  return result
}
