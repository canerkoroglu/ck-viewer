import { getLocale } from '@shared/i18n'
import { core } from '../ctx'
import { setting } from '../settings'
import { countryNameOf } from '../util'
import { log } from '../../node/log'
import { geocoder } from '../geo/service'
import { computeEvents, detectHome, TRIP_GAP_MS, type ComputedEvent, type EvPhoto, type LatLon } from './segment'

/**
 * Catalog side of automatic events: loads photos, runs computeEvents, and reconciles the result with
 * the `events` table. Existing events are matched to new ones by photo overlap so ids (sidebar/nav
 * sources) and user renames stay stable across recomputes.
 */

/**
 * Language of the automatic titles (`events.auto_title`, `place_name`), kept as an internal `settings` row outside
 * SETTINGS_SCHEMA and written after every full pass. Catalogs from before localization have none: English titles.
 */
export const TITLE_LOCALE_KEY = 'internal.eventTitleLocale'

interface PhotoRow {
  id: number
  taken_local: number
  rating: number
  favorite: number
  lat: number | null
  lon: number | null
  country_cc: string | null
  admin1: string | null
  city: string | null
  event_id: number | null
}

interface OldEvent {
  id: number
  title: string
  user_title: number
  start_local: number
  end_local: number
}

export interface Home extends LatLon {
  cc: string | null
  label: string | null
  source: 'setting' | 'library' | 'timezone'
}

let homeCache: Home | null | undefined

export function invalidateHome(): void {
  homeCache = undefined
}

/** Home location: setting → dominant library geocell → system time zone's main city → best library cell. */
export function resolveHome(): Home | null {
  if (homeCache !== undefined) return homeCache
  const geo = geocoder()
  const s = setting('events.home')
  if (s) {
    const pl = geo?.reverse(s.lat, s.lon)
    return (homeCache = { lat: s.lat, lon: s.lon, cc: pl?.cc ?? null, label: s.label ?? pl?.name ?? null, source: 'setting' })
  }
  const pts = core.sql.all<{ t: number; lat: number; lon: number }>(
    `SELECT p.taken_local AS t, l.lat, l.lon FROM photos p JOIN photo_location l ON l.photo_id = p.id WHERE p.taken_local IS NOT NULL AND p.hidden = 0`
  )
  const lib = detectHome(pts)
  const fromLib = (h: NonNullable<typeof lib>): Home => {
    const pl = geo?.reverse(h.lat, h.lon)
    return { lat: h.lat, lon: h.lon, cc: pl?.cc ?? null, label: pl?.name ?? null, source: 'library' }
  }
  if (lib?.confident) return (homeCache = fromLib(lib))
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const tzPlace = tz ? geo?.timezonePlace(tz) : null
  if (tzPlace) return (homeCache = { lat: tzPlace.lat, lon: tzPlace.lon, cc: tzPlace.cc, label: tzPlace.name, source: 'timezone' })
  return (homeCache = lib ? fromLib(lib) : null)
}

const countryName = (cc: string): string => countryNameOf(cc) ?? geocoder()?.country(cc)?.name ?? cc

function loadPhotos(lo: number, hi: number): PhotoRow[] {
  return core.sql.all<PhotoRow>(
    `SELECT p.id, p.taken_local, p.rating, p.favorite, p.event_id, l.lat, l.lon, l.country_cc, l.admin1, l.city
       FROM photos p LEFT JOIN photo_location l ON l.photo_id = p.id
       WHERE p.taken_local IS NOT NULL AND p.hidden = 0 AND p.taken_local BETWEEN ? AND ?
       ORDER BY p.taken_local, p.id`,
    lo,
    hi
  )
}

/** min/max aggregate (always one row; columns null when nothing matched). */
interface SpanRow {
  a: number | null
  b: number | null
}

/** Grow [lo, hi] until no event straddles its margins (so a window recompute never cuts an event in half). */
function expandWindow(lo: number, hi: number, margin: number): [number, number] {
  const q = core.sql.q<SpanRow>('SELECT min(start_local) AS a, max(end_local) AS b FROM events WHERE end_local >= ? AND start_local <= ?')
  for (let i = 0; i < 50; i++) {
    const r = q.get(lo - margin, hi + margin)
    const nlo = Math.min(lo, r?.a ?? lo)
    const nhi = Math.max(hi, r?.b ?? hi)
    if (nlo === lo && nhi === hi) break
    lo = nlo
    hi = nhi
  }
  return [lo - margin, hi + margin]
}

export interface RecomputeResult {
  events: number
  trips: number
  changed: boolean
}

let running = false

/**
 * Recompute events for photos taken within [from, to] (whole library when omitted).
 * Window mode is used incrementally after imports/geocoding; the idle tick runs a full pass when dirty.
 */
export function recomputeEvents(range?: { from: number; to: number }): RecomputeResult {
  if (running) return { events: 0, trips: 0, changed: false }
  running = true
  const t0 = Date.now()
  const full = !range
  try {
    if (full) invalidateHome()
    const home = resolveHome()
    const gapHours = setting('events.gapHours')
    const tripKm = setting('events.tripKm')
    const margin = Math.max(gapHours * 3600_000, TRIP_GAP_MS)
    const [lo, hi] = range ? expandWindow(range.from, range.to, margin) : [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
    const rows = loadPhotos(lo, hi)
    const photos: EvPhoto[] = rows.map((r) => ({
      id: r.id,
      t: r.taken_local,
      lat: r.lat,
      lon: r.lon,
      cc: r.country_cc,
      admin1: r.admin1,
      city: r.city,
      rating: r.rating,
      fav: !!r.favorite
    }))
    const geo = geocoder()
    const computed = computeEvents(photos, {
      gapHours,
      tripKm,
      home,
      homeCc: home?.cc ?? null,
      countryName,
      continentOf: (cc) => geo?.country(cc)?.continent ?? null
    })
    const res = reconcile(rows, computed, lo, hi)
    log.info('events recomputed', { full, photos: rows.length, events: computed.length, changed: res.changed, ms: Date.now() - t0 })
    // After a full pass every automatic title is in the current language.
    if (full)
      core.sql
        .q(
          'INSERT INTO settings(key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        )
        .run(TITLE_LOCALE_KEY, JSON.stringify(getLocale()), Date.now())
    if (res.changed) {
      core.emit('events.changed', {})
      core.emit('query.invalidated', { reason: 'events' })
    }
    return res
  } finally {
    running = false
  }
}

function reconcile(rows: PhotoRow[], computed: ComputedEvent[], lo: number, hi: number): RecomputeResult {
  const old = core.sql.all<OldEvent>('SELECT id, title, user_title, start_local, end_local FROM events WHERE start_local >= ? AND end_local <= ?', lo, hi)
  const oldById = new Map(old.map((e) => [e.id, e]))
  const oldOf = new Map<number, number>() // photo → old event
  const oldSize = new Map<number, number>()
  for (const r of rows)
    if (r.event_id !== null && oldById.has(r.event_id)) {
      oldOf.set(r.id, r.event_id)
      oldSize.set(r.event_id, (oldSize.get(r.event_id) ?? 0) + 1)
    }
  // Greedy matching by overlap (largest first); a match needs ≥ half of the smaller event.
  const pairs: { ni: number; oid: number; n: number }[] = []
  computed.forEach((ev, ni) => {
    const m = new Map<number, number>()
    for (const id of ev.photoIds) {
      const o = oldOf.get(id)
      if (o !== undefined) m.set(o, (m.get(o) ?? 0) + 1)
    }
    for (const [oid, n] of m) if (n * 2 >= Math.min(ev.photoIds.length, oldSize.get(oid) ?? 0)) pairs.push({ ni, oid, n })
  })
  pairs.sort((a, b) => b.n - a.n)
  const matchOf = new Map<number, number>()
  const usedOld = new Set<number>()
  for (const p of pairs) {
    if (matchOf.has(p.ni) || usedOld.has(p.oid)) continue
    matchOf.set(p.ni, p.oid)
    usedOld.add(p.oid)
  }

  const now = Date.now()
  let changed = false
  const newOf = new Map<number, number>() // photo → event id
  core.sql.tx(() => {
    const upd = core.sql.q(
      `UPDATE events SET kind = ?, title = CASE WHEN user_title = 1 THEN title ELSE ? END, auto_title = ?, start_local = ?, end_local = ?,
         photo_count = ?, cover_photo_id = ?, country_cc = ?, place_name = ?, center_lat = ?, center_lon = ?, distance_km = ?, day_count = ?
       WHERE id = ?`
    )
    const ins = core.sql.q(
      `INSERT INTO events(kind, title, auto_title, user_title, start_local, end_local, photo_count, cover_photo_id, country_cc, place_name,
         center_lat, center_lon, distance_km, day_count, created_at) VALUES (?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)`
    )
    const same = core.sql.q(
      `SELECT 1 FROM events WHERE id = ? AND kind = ? AND auto_title IS ? AND start_local = ? AND end_local = ? AND photo_count = ?
         AND cover_photo_id IS ? AND place_name IS ? AND day_count = ?`
    )
    computed.forEach((ev, ni) => {
      const vals = [
        ev.kind,
        ev.title,
        ev.title,
        ev.start,
        ev.end,
        ev.photoIds.length,
        ev.coverId,
        ev.countryCc,
        ev.placeName,
        ev.centerLat,
        ev.centerLon,
        ev.distanceKm,
        ev.dayCount
      ] as const
      const oid = matchOf.get(ni)
      let id: number
      if (oid !== undefined) {
        id = oid
        if (!same.get(oid, ev.kind, ev.title, ev.start, ev.end, ev.photoIds.length, ev.coverId, ev.placeName, ev.dayCount)) {
          upd.run(...vals, oid)
          changed = true
        }
      } else {
        id = Number(ins.run(...vals, now).lastInsertRowid)
        changed = true
      }
      for (const pid of ev.photoIds) newOf.set(pid, id)
    })
    const del = core.sql.q('DELETE FROM events WHERE id = ?')
    for (const e of old)
      if (!usedOld.has(e.id)) {
        del.run(e.id)
        changed = true
      }
    const setEv = core.sql.q('UPDATE photos SET event_id = ? WHERE id = ?')
    for (const r of rows) {
      const next = newOf.get(r.id) ?? null
      if (next !== r.event_id) {
        setEv.run(next, r.id)
        changed = true
      }
    }
    // Hidden photos never belong to automatic events.
    const hid = core.sql.q('UPDATE photos SET event_id = NULL WHERE hidden = 1 AND event_id IS NOT NULL AND taken_local BETWEEN ? AND ?').run(lo, hi)
    if (hid.changes) changed = true
  })
  return { events: computed.filter((e) => e.kind === 'event').length, trips: computed.filter((e) => e.kind === 'trip').length, changed }
}

/** Time span of the given photos (for windowed recomputes). */
export function spanOf(ids: number[]): { from: number; to: number } | null {
  if (!ids.length) return null
  const r = core.sql.get<SpanRow>(
    'SELECT min(taken_local) AS a, max(taken_local) AS b FROM photos WHERE id IN (SELECT value FROM json_each(?)) AND taken_local IS NOT NULL',
    JSON.stringify(ids)
  )
  return !r || r.a === null || r.b === null ? null : { from: r.a, to: r.b }
}
