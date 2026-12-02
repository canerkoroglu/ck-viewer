import { join } from 'node:path'
import { core } from '../ctx'
import { log } from '../../node/log'
import { chunks, countryNameOf, qs } from '../util'
import type { PlaceDTO } from '@shared/contract/geo'
import { Geocoder, type Place } from './geonames'

/** Process-wide geocoder over resources/geo/geonames.sqlite (null when the dataset is missing). */
let instance: Geocoder | null | undefined

export function geocoder(): Geocoder | null {
  if (instance !== undefined) return instance
  const file = join(core.env.resources, 'geo', 'geonames.sqlite')
  try {
    instance = Geocoder.open(file)
    if (!instance) log.warn('geonames.sqlite missing — offline geocoding disabled (run pnpm build:geonames)', { file })
  } catch (err) {
    log.error('geonames.sqlite failed to open', err)
    instance = null
  }
  return instance
}

interface LocRow {
  photo_id: number
  lat: number
  lon: number
}

/** Reverse-geocode the given photos' locations and store place fields. Returns ids whose place changed. */
export function geocodePhotos(ids: number[]): number[] {
  const geo = geocoder()
  if (!geo || !ids.length) return []
  const changed: number[] = []
  const upd = core.sql.q(
    `UPDATE photo_location SET place_id = ?, country_cc = ?, admin1 = ?, city = ?, admin2 = ?, landmark = ?, landmark_id = ?, geocoded = 1
     WHERE photo_id = ? AND lat = ? AND lon = ?`
  )
  const prevQ = core.sql.q<{ place_id: number | null; landmark_id: number | null }>('SELECT place_id, landmark_id FROM photo_location WHERE photo_id = ?')
  for (const chunk of chunks(ids)) {
    const rows = core.sql.db.prepare<unknown[], LocRow>(`SELECT photo_id, lat, lon FROM photo_location WHERE photo_id IN (${qs(chunk.length)})`).all(...chunk)
    const results = rows.map((r) => ({ r, p: geo.reverse(r.lat, r.lon), m: geo.landmark(r.lat, r.lon) }))
    core.sql.tx(() => {
      for (const { r, p, m } of results) {
        const prev = prevQ.get(r.photo_id)
        upd.run(p?.id ?? null, p?.cc ?? null, p?.admin1 ?? null, p?.name ?? null, p?.admin2 ?? null, m?.name ?? null, m?.id ?? null, r.photo_id, r.lat, r.lon)
        if ((prev?.place_id ?? null) !== (p?.id ?? null) || (prev?.landmark_id ?? null) !== (m?.id ?? null)) changed.push(r.photo_id)
      }
    })
  }
  return changed
}

export const placeDto = (p: Place): PlaceDTO => ({
  id: p.id,
  name: p.name,
  admin1: p.admin1,
  country: countryNameOf(p.cc) ?? p.country,
  cc: p.cc,
  lat: p.lat,
  lon: p.lon,
  population: p.population,
  ...(p.landmark ? { landmark: true } : {})
})
