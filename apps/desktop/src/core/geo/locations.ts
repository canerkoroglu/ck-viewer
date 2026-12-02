import { t } from '@shared/i18n'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { pushUndo } from '../undo'
import { afterUserChange } from '../mutate'
import { geocoder } from './service'
import type { Place } from './geonames'
import { invalidateMapIndex } from './clusters'

/**
 * Location edits: manual (GEO-06) and GPX track matches (GEO-09). Writes photo_location (source 'manual' / 'gpx',
 * camera location kept in original_lat/lon), photo_geo, photos.has_gps; bumps user_rev so XMP sync writes GPS; undoable.
 */

interface LocState {
  photo_id: number
  lat: number
  lon: number
  alt: number | null
  source: string
  place_id: number | null
  country_cc: string | null
  admin1: string | null
  city: string | null
  admin2: string | null
  landmark: string | null
  landmark_id: number | null
  geocoded: number
  original_lat: number | null
  original_lon: number | null
}

/** Snapshot: photo id → location row (null = no location). */
type Snapshot = Map<number, LocState | null>

function snapshot(ids: number[]): Snapshot {
  const out: Snapshot = new Map(ids.map((id) => [id, null]))
  for (const chunk of chunks(ids)) {
    const rows = core.sql.db.prepare<unknown[], LocState>(`SELECT * FROM photo_location WHERE photo_id IN (${qs(chunk.length)})`).all(...chunk)
    for (const r of rows) out.set(r.photo_id, r)
  }
  return out
}

/** Apply a snapshot verbatim (used for edits, undo and redo). */
function apply(state: Snapshot): void {
  const now = Date.now()
  const del = core.sql.q('DELETE FROM photo_location WHERE photo_id = ?')
  const delGeo = core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?')
  const ins = core.sql.q(
    `INSERT INTO photo_location(photo_id, lat, lon, alt, source, place_id, country_cc, admin1, city, admin2, landmark, landmark_id, geocoded,
       original_lat, original_lon)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
  const geo = core.sql.q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
  const photo = core.sql.q('UPDATE photos SET has_gps = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?')
  const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  core.sql.tx(() => {
    for (const [id, s] of state) {
      del.run(id)
      delGeo.run(id)
      if (s) {
        ins.run(
          id,
          s.lat,
          s.lon,
          s.alt,
          s.source,
          s.place_id,
          s.country_cc,
          s.admin1,
          s.city,
          s.admin2,
          s.landmark,
          s.landmark_id,
          s.geocoded,
          s.original_lat,
          s.original_lon
        )
        geo.run(id, s.lat, s.lat, s.lon, s.lon)
      }
      photo.run(s ? 1 : 0, now, id)
      dirty.run(id)
    }
  })
}

type Change = (prev: LocState | null, id: number) => LocState | null

async function edit(ids: number[], label: string, change: Change): Promise<number> {
  const exist = new Set<number>()
  for (const chunk of chunks(ids))
    for (const id of core.sql.db
      .prepare<unknown[], number>(`SELECT id FROM photos WHERE id IN (${qs(chunk.length)})`)
      .pluck()
      .all(...chunk))
      exist.add(id)
  const valid = ids.filter((id) => exist.has(id))
  if (!valid.length) return 0
  const before = snapshot(valid)
  const after: Snapshot = new Map()
  for (const [id, prev] of before) {
    const next = change(prev, id)
    if (next !== prev) after.set(id, next)
  }
  if (!after.size) return 0
  const changed = [...after.keys()]
  const prevState: Snapshot = new Map(changed.map((id) => [id, before.get(id) ?? null]))
  const run = async (s: Snapshot) => {
    apply(s)
    await done(changed)
  }
  await run(after)
  pushUndo({ label, undo: () => run(prevState), redo: () => run(after) })
  return changed.length
}

/** Callbacks run after any location change (events recompute etc.); registered by feature init. */
const listeners: ((ids: number[]) => void)[] = []
export function onLocationsChanged(fn: (ids: number[]) => void): void {
  listeners.push(fn)
}

/** Notifications for locations changed outside these edits too (importers): map index, listeners, `geo.changed`. */
export function locationsChanged(ids: number[]): void {
  invalidateMapIndex()
  for (const fn of listeners) fn(ids)
  core.emit('geo.changed', {})
}

async function done(ids: number[]): Promise<void> {
  locationsChanged(ids)
  await afterUserChange(ids)
}

const isCamera = (s: string) => s === 'exif' || s === 'xmp'

/** New location row for a user-assigned position; a replaced camera location is kept for Revert. */
function assigned(prev: LocState | null, id: number, lat: number, lon: number, alt: number | null, place: Place | null, source: 'manual' | 'gpx'): LocState {
  const mark = geocoder()?.landmark(lat, lon) ?? null
  return {
    photo_id: id,
    lat,
    lon,
    alt,
    source,
    place_id: place?.id ?? null,
    country_cc: place?.cc ?? null,
    admin1: place?.admin1 ?? null,
    city: place?.name ?? null,
    admin2: place?.admin2 ?? null,
    landmark: mark?.name ?? null,
    landmark_id: mark?.id ?? null,
    geocoded: place ? 1 : 0,
    original_lat: prev ? (prev.original_lat ?? (isCamera(prev.source) ? prev.lat : null)) : null,
    original_lon: prev ? (prev.original_lon ?? (isCamera(prev.source) ? prev.lon : null)) : null
  }
}

export async function setLocation(ids: number[], lat: number, lon: number, alt: number | null): Promise<number> {
  const place = geocoder()?.reverse(lat, lon) ?? null
  return edit(ids, t('core.geo.undo.setLocation', { count: ids.length }), (prev, id) => assigned(prev, id, lat, lon, alt, place, 'manual'))
}

export interface TrackFix {
  lat: number
  lon: number
  alt: number | null
  /** Reverse-geocoded place (null: none or no dataset). */
  place: Place | null
}

/** Per-photo positions from GPX track logs (GEO-09): source 'gpx', XMP GPS sync, one undo step. */
export async function setTrackLocations(fixes: Map<number, TrackFix>, label: string): Promise<number> {
  return edit([...fixes.keys()], label, (prev, id) => {
    const f = fixes.get(id)!
    return assigned(prev, id, f.lat, f.lon, f.alt, f.place, 'gpx')
  })
}

export async function clearLocation(ids: number[]): Promise<number> {
  return edit(ids, t('core.geo.undo.removeLocation', { count: ids.length }), (prev) => (prev ? null : prev))
}

/** Back to the camera location kept in original_lat/lon. */
export async function revertLocation(ids: number[]): Promise<number> {
  const geo = geocoder()
  return edit(ids, t('core.geo.undo.revertLocation'), (prev, id) => {
    if (!prev || prev.original_lat === null || prev.original_lon === null) return prev
    const place = geo?.reverse(prev.original_lat, prev.original_lon) ?? null
    const mark = geo?.landmark(prev.original_lat, prev.original_lon) ?? null
    return {
      photo_id: id,
      lat: prev.original_lat,
      lon: prev.original_lon,
      alt: null,
      source: 'exif',
      place_id: place?.id ?? null,
      country_cc: place?.cc ?? null,
      admin1: place?.admin1 ?? null,
      city: place?.name ?? null,
      admin2: place?.admin2 ?? null,
      landmark: mark?.name ?? null,
      landmark_id: mark?.id ?? null,
      geocoded: place ? 1 : 0,
      original_lat: null,
      original_lon: null
    }
  })
}
