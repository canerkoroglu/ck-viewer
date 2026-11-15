import Database from 'better-sqlite3'
import type { Database as DB, Statement } from 'better-sqlite3'
import { existsSync } from 'node:fs'

/**
 * Offline reverse geocoder + place search over resources/geo/geonames.sqlite
 * (built by scripts/build-geonames.mjs from GeoNames cities1000, CC BY 4.0).
 *
 * Reverse lookup: R*Tree bbox around the point, expanding radius 10 → 50 → 200 km, then haversine
 * distance weighted by population (big cities absorb their neighbourhoods; a village right under
 * the point still wins over a far metropolis). City-section entries (PPLX) are only a last resort.
 */

export interface Place {
  id: number
  name: string
  lat: number
  lon: number
  cc: string
  country: string
  admin1: string | null
  population: number
  /** Distance from the query point (reverse lookups only). */
  km?: number
}

const EARTH_KM = 6371.0088
const RAD = Math.PI / 180

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD
  const dLon = (lon2 - lon1) * RAD
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

const RADII_KM = [10, 50, 200]
/** Population exponent of the distance weighting (tuned on Rome/Tokyo/Kyoto/Ciampino/Fiesole/Brooklyn cases). */
const POP_EXP = 0.3
/** Distances below this are treated as equal (the point is "in" the place). */
const NEAR_KM = 0.5

interface Row {
  geoname_id: number
  name: string
  lat: number
  lon: number
  country_cc: string
  population: number
  feature_code: string
  admin1: string | null
  country: string | null
}

interface CountryRow {
  name: string
  continent: string | null
}

const COLS = `p.geoname_id, p.name, p.lat, p.lon, p.country_cc, p.population, p.feature_code, a.name AS admin1, c.name AS country`
const JOINS = `LEFT JOIN admin1 a ON a.code = p.country_cc || '.' || p.admin1_code LEFT JOIN countries c ON c.cc = p.country_cc`

/** Bounding boxes (lon ranges split at the antimeridian) for a radius around a point. */
export function radiusBoxes(lat: number, lon: number, km: number): [number, number, number, number][] {
  const dLat = km / 110.574
  const cos = Math.cos(lat * RAD)
  const dLon = cos < 1e-6 ? 180 : Math.min(180, km / (111.32 * cos))
  const minLat = Math.max(-90, lat - dLat)
  const maxLat = Math.min(90, lat + dLat)
  if (dLon >= 180) return [[minLat, maxLat, -180, 180]]
  const a = lon - dLon
  const b = lon + dLon
  if (a < -180)
    return [
      [minLat, maxLat, a + 360, 180],
      [minLat, maxLat, -180, b]
    ]
  if (b > 180)
    return [
      [minLat, maxLat, a, 180],
      [minLat, maxLat, -180, b - 360]
    ]
  return [[minLat, maxLat, a, b]]
}

export class Geocoder {
  readonly db: DB
  private box: Statement<unknown[], Row>
  private byId: Statement<unknown[], Row>
  private fts: Statement<unknown[], Row>
  private tz: Statement<unknown[], Row>
  private countryQ: Statement<unknown[], CountryRow>
  readonly attribution: string

  constructor(file: string) {
    this.db = new Database(file, { readonly: true, fileMustExist: true })
    this.db.pragma('query_only = ON')
    this.box = this.db.prepare<unknown[], Row>(
      `SELECT ${COLS} FROM places_rtree r JOIN places p ON p.geoname_id = r.geoname_id ${JOINS}
       WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?`
    )
    this.byId = this.db.prepare<unknown[], Row>(`SELECT ${COLS} FROM places p ${JOINS} WHERE p.geoname_id = ?`)
    this.fts = this.db.prepare<unknown[], Row>(
      `SELECT ${COLS}, (lower(p.name) = lower(?) OR lower(p.ascii_name) = lower(?)) AS exact FROM places p ${JOINS}
       WHERE p.geoname_id IN (SELECT rowid FROM places_fts WHERE places_fts MATCH ? LIMIT 5000)
       ORDER BY exact DESC, p.population DESC LIMIT ?`
    )
    this.tz = this.db.prepare<unknown[], Row>(`SELECT ${COLS} FROM timezones t JOIN places p ON p.geoname_id = t.geoname_id ${JOINS} WHERE t.tz = ?`)
    this.countryQ = this.db.prepare<unknown[], CountryRow>('SELECT name, continent FROM countries WHERE cc = ?')
    const attr = this.db.prepare<unknown[], string>(`SELECT value FROM meta WHERE key = 'attribution'`).pluck().get()
    this.attribution = attr ?? 'Contains data from GeoNames (geonames.org), CC BY 4.0'
  }

  static open(file: string): Geocoder | null {
    if (!existsSync(file)) return null
    return new Geocoder(file)
  }

  close(): void {
    this.db.close()
  }

  private place(r: Row, km?: number): Place {
    return {
      id: r.geoname_id,
      name: r.name,
      lat: r.lat,
      lon: r.lon,
      cc: r.country_cc,
      country: r.country ?? r.country_cc,
      admin1: r.admin1,
      population: r.population,
      km
    }
  }

  private candidates(lat: number, lon: number, km: number): { r: Row; d: number }[] {
    const out: { r: Row; d: number }[] = []
    for (const [a, b, c, d] of radiusBoxes(lat, lon, km))
      for (const r of this.box.all(a, b, c, d)) {
        const dist = haversineKm(lat, lon, r.lat, r.lon)
        if (dist <= km) out.push({ r, d: dist })
      }
    return out
  }

  /** Nearest meaningful populated place, or null (open ocean, Antarctica). */
  reverse(lat: number, lon: number): Place | null {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    let fallback: { r: Row; d: number } | null = null
    for (const km of RADII_KM) {
      const cands = this.candidates(lat, lon, km)
      let best: { r: Row; d: number; s: number } | null = null
      for (const c of cands) {
        if (c.r.feature_code === 'PPLX') {
          if (!fallback || c.d < fallback.d) fallback = c
          continue
        }
        const s = Math.max(c.d, NEAR_KM) / Math.pow(Math.max(c.r.population, 100), POP_EXP)
        if (!best || s < best.s || (s === best.s && c.r.population > best.r.population)) best = { ...c, s }
      }
      if (best) return this.place(best.r, best.d)
    }
    return fallback ? this.place(fallback.r, fallback.d) : null
  }

  get(id: number): Place | null {
    const r = this.byId.get(id)
    return r ? this.place(r) : null
  }

  /** Offline place search (FTS5 over names, alternate names, region/country), exact names first, then by population. */
  search(text: string, limit = 20): Place[] {
    const tokens = text
      .normalize('NFC')
      .split(/[\s,;]+/)
      .map((t) => t.replace(/["*^():]/g, ''))
      .filter(Boolean)
      .slice(0, 8)
    if (!tokens.length) return []
    const match = tokens.map((t) => `"${t}"*`).join(' ')
    const first = tokens.length === 1 ? tokens[0] : text.split(',')[0].trim()
    return this.fts.all(first, first, match, limit).map((r) => this.place(r))
  }

  /** Representative place of an IANA time zone (home fallback when the library has no clear home). */
  timezonePlace(tz: string): Place | null {
    const r = this.tz.get(tz)
    return r ? this.place(r) : null
  }

  country(cc: string): CountryRow | null {
    return this.countryQ.get(cc.toUpperCase()) ?? null
  }
}
