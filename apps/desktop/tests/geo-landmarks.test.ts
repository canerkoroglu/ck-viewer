import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Geocoder } from '../src/core/geo/geonames'
import { placeLine } from '../src/renderer/src/lib/place'

/** geonames.sqlite schema 2: districts and landmarks (synthetic dataset, same tables as scripts/build-geonames.mjs). */

let dir = ''
let geo: Geocoder

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-geo2-'))
  const file = join(dir, 'g.sqlite')
  const db = new Database(file)
  db.exec(`
    CREATE TABLE countries (cc TEXT PRIMARY KEY, name TEXT NOT NULL, iso3 TEXT, continent TEXT, capital TEXT, population INTEGER, geoname_id INTEGER);
    CREATE TABLE admin1 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER);
    CREATE TABLE admin2 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER);
    CREATE TABLE places (geoname_id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT NOT NULL, lat REAL, lon REAL, country_cc TEXT,
      admin1_code TEXT, admin2_code TEXT, population INTEGER, feature_code TEXT, timezone TEXT);
    CREATE TABLE landmarks (geoname_id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT NOT NULL, lat REAL, lon REAL, country_cc TEXT,
      admin1_code TEXT, admin2_code TEXT, feature_class TEXT, feature_code TEXT, names INTEGER, radius_km REAL);
    CREATE VIRTUAL TABLE places_rtree USING rtree(geoname_id, min_lat, max_lat, min_lon, max_lon);
    CREATE VIRTUAL TABLE landmarks_rtree USING rtree(geoname_id, min_lat, max_lat, min_lon, max_lon);
    CREATE VIRTUAL TABLE places_fts USING fts5(name, ascii_name, alt_names, region, content='', tokenize='unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE landmarks_fts USING fts5(name, ascii_name, alt_names, region, content='', tokenize='unicode61 remove_diacritics 2');
    CREATE TABLE timezones (tz TEXT PRIMARY KEY, geoname_id INTEGER NOT NULL);
    INSERT INTO countries(cc, name) VALUES ('TR', 'Turkey');
    INSERT INTO admin1(code, name) VALUES ('TR.20', 'Denizli'), ('TR.50', 'Nevşehir');
    INSERT INTO admin2(code, name) VALUES ('TR.20.100', 'Pamukkale'), ('TR.50.200', 'Ürgüp');
  `)
  const place = db.prepare('INSERT INTO places VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  const prt = db.prepare('INSERT INTO places_rtree VALUES (?,?,?,?,?)')
  const pfts = db.prepare('INSERT INTO places_fts(rowid, name, ascii_name, alt_names, region) VALUES (?,?,?,?,?)')
  for (const [id, name, lat, lon, a1, a2, pop] of [
    [1, 'Karahayıt', 37.962, 29.103, '20', '100', 5000],
    [2, 'Göreme', 38.643, 34.828, '50', '200', 2100]
  ] as const) {
    place.run(id, name, name, lat, lon, 'TR', a1, a2, pop, 'PPL', 'Europe/Istanbul')
    prt.run(id, lat, lat, lon, lon)
    pfts.run(id, name, name, '', '')
  }
  const lm = db.prepare('INSERT INTO landmarks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
  const lrt = db.prepare('INSERT INTO landmarks_rtree VALUES (?,?,?,?,?)')
  const lfts = db.prepare('INSERT INTO landmarks_fts(rowid, name, ascii_name, alt_names, region) VALUES (?,?,?,?,?)')
  for (const [id, name, lat, lon, fc, code, names, r] of [
    [10, 'Pamukkale', 37.924, 29.124, 'S', 'HSTS', 40, 1],
    [11, 'Hierapolis', 37.925, 29.127, 'S', 'ANS', 25, 1.5],
    [12, 'Göreme National Park', 38.66, 34.85, 'L', 'PRK', 12, 4],
    [13, 'Obscure Hill', 37.93, 29.13, 'T', 'MT', 4, 4]
  ] as const) {
    lm.run(id, name, name, lat, lon, 'TR', '20', '100', fc, code, names, r)
    lrt.run(id, lat, lat, lon, lon)
    lfts.run(id, name, name, '', '')
  }
  db.close()
  geo = new Geocoder(file)
})

afterAll(() => {
  geo.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('districts and landmarks', () => {
  it('adds the district to the reverse-geocoded place', () => {
    const p = geo.reverse(37.95, 29.11)!
    expect(p).toMatchObject({ name: 'Karahayıt', admin1: 'Denizli', admin2: 'Pamukkale' })
  })

  it('names the landmark the photo was taken at, relatively closest and better known first', () => {
    // On the travertines: Pamukkale (0.1 km of 1 km) beats Hierapolis (0.4 km of 1.5 km) and the hill (4 km radius).
    expect(geo.landmark(37.9245, 29.1245)?.name).toBe('Pamukkale')
    // Inside the park's 4 km but outside the small sites' radii.
    expect(geo.landmark(38.67, 34.86)).toMatchObject({ name: 'Göreme National Park', fclass: 'L', fcode: 'PRK' })
    // Far from all of them.
    expect(geo.landmark(37.8, 29.0)).toBeNull()
    expect(geo.landmark(Number.NaN, 0)).toBeNull()
  })

  it('finds landmarks in place search after settlements with the same name', () => {
    const r = geo.search('Pamukkale', 5)
    expect(r.map((p) => p.name)).toContain('Pamukkale')
    expect(r.find((p) => p.name === 'Pamukkale')?.landmark).toBe(true)
    expect(geo.search('Göreme', 5).map((p) => [p.name, !!p.landmark])).toEqual([
      ['Göreme', false],
      ['Göreme National Park', true]
    ])
  })

  it('builds one place line without repeating names', () => {
    const l = { landmark: 'Pamukkale', city: 'Karahayıt', admin2: 'Pamukkale', admin1: 'Denizli', country: 'Turkey' }
    expect(placeLine(l)).toBe('Pamukkale, Karahayıt, Denizli, Turkey')
    expect(placeLine(l, true)).toBe('Pamukkale, Karahayıt, Turkey')
    expect(placeLine(null)).toBe('')
  })
})
