import Database from 'better-sqlite3'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { geocodePhotos } from '../src/core/geo/service'
import { recomputeEvents } from '../src/core/events/store'
import { clearLocation, setLocation } from '../src/core/geo/locations'
import { undo } from '../src/core/undo'

/** Catalog-level flow: geocode → events → rename stability → incremental growth → location edit + undo. */

const APP = join(__dirname, '..')
const RES = join(APP, 'resources')
const HAS_DB = existsSync(join(RES, 'geo', 'geonames.sqlite'))

function catalog(): Sql {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(['0001_init.sql', '0003_geo_events.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))
  migrate(db, loadMigrations(files))
  return new Sql(db)
}

let uuid = 0
function addPhoto(taken: number, gps: [number, number] | null): number {
  const id = Number(
    core.sql
      .q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, has_gps) VALUES (?, 'image', 'jpeg', 0, 0, ?, ?)`)
      .run(`u${++uuid}`, taken, gps ? 1 : 0).lastInsertRowid
  )
  if (gps) {
    core.sql.q(`INSERT INTO photo_location(photo_id, lat, lon, source) VALUES (?,?,?, 'exif')`).run(id, gps[0], gps[1])
    core.sql.q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)').run(id, gps[0], gps[0], gps[1], gps[1])
  }
  return id
}

const at = (y: number, m: number, d: number, h: number, min = 0) => Date.UTC(y, m - 1, d, h, min)
const series = (start: number, n: number, gps: [number, number]) => Array.from({ length: n }, (_, i) => addPhoto(start + i * 185 * 60_000, gps))

describe.skipIf(!HAS_DB)('events & locations on a catalog', () => {
  it('builds, renames, grows and edits', async () => {
    core.env = { userData: '/tmp', resources: RES, catalogDir: '/tmp', cacheDir: '/tmp', modelsDir: '/tmp', logsDir: '/tmp', dev: false }
    core.sql = catalog()
    core.sql.q(`INSERT INTO settings(key, value, updated_at) VALUES ('events.home', ?, 0)`).run(JSON.stringify({ lat: 52.52, lon: 13.405 }))

    // The fixture library: Berlin (home), Japan Oct 2024, Italy May 2025.
    const berlin = series(at(2023, 12, 24, 20, 28), 3, [52.52, 13.405])
    series(at(2024, 10, 2, 10, 14), 3, [35.6762, 139.6503])
    series(at(2024, 10, 5, 16, 51), 3, [34.9858, 135.7588])
    const rome = series(at(2025, 5, 10, 10), 4, [41.9028, 12.4964])
    series(at(2025, 5, 13, 11, 37), 3, [43.7696, 11.2558])
    const loose = addPhoto(at(2025, 5, 11, 12), null)

    const ids = (core.sql.q('SELECT id FROM photos').all() as { id: number }[]).map((r) => r.id)
    expect(geocodePhotos(ids).length).toBe(16)
    const city = core.sql.q('SELECT city, admin1, country_cc, geocoded FROM photo_location WHERE photo_id = ?')
    expect(city.get(rome[0])).toEqual({ city: 'Rome', admin1: 'Lazio', country_cc: 'IT', geocoded: 1 })

    const r = recomputeEvents()
    expect(r).toMatchObject({ events: 1, trips: 2, changed: true })
    const list = () =>
      core.sql.q('SELECT id, kind, title, user_title, photo_count, place_name FROM events ORDER BY start_local').all() as {
        id: number
        kind: string
        title: string
        user_title: number
        photo_count: number
        place_name: string
      }[]
    const first = list()
    expect(first.map((e) => [e.kind, e.title, e.photo_count])).toEqual([
      ['event', 'Berlin, 24 Dec 2023', 3],
      ['trip', 'Trip to Japan, Oct 2024', 6],
      ['trip', 'Trip to Italy, May 2025', 8]
    ])
    const ev = (id: number) => (core.sql.q('SELECT event_id FROM photos WHERE id = ?').get(id) as { event_id: number | null }).event_id
    expect(ev(loose)).toBe(first[2].id) // GPS-less photo inside the trip
    expect(ev(berlin[0])).toBe(first[0].id)
    expect(recomputeEvents().changed).toBe(false)

    // Rename survives full and incremental recomputes; ids stay stable.
    core.sql.q('UPDATE events SET title = ?, user_title = 1 WHERE id = ?').run('Honeymoon', first[2].id)
    series(at(2025, 5, 15, 10), 3, [43.7696, 11.2558])
    recomputeEvents({ from: at(2025, 5, 15, 10), to: at(2025, 5, 15, 17) })
    const grown = list()
    expect(grown[2]).toMatchObject({ id: first[2].id, title: 'Honeymoon', user_title: 1, photo_count: 11 })
    expect(grown[1].id).toBe(first[1].id)
    recomputeEvents()
    expect(list()[2]).toMatchObject({ id: first[2].id, title: 'Honeymoon' })

    // Manual location: geocoded inline, camera location kept, undoable.
    expect(await setLocation([loose, rome[0]], 43.7696, 11.2558, null)).toBe(2)
    const loc = core.sql.q('SELECT city, source, original_lat FROM photo_location WHERE photo_id = ?')
    expect(loc.get(loose)).toEqual({ city: 'Florence', source: 'manual', original_lat: null })
    expect(loc.get(rome[0])).toEqual({ city: 'Florence', source: 'manual', original_lat: 41.9028 })
    const gps = (id: number) => core.sql.q('SELECT has_gps, user_rev FROM photos WHERE id = ?').get(id)
    expect(gps(loose)).toEqual({ has_gps: 1, user_rev: 1 })
    expect(core.sql.q('SELECT count(*) AS n FROM photo_geo WHERE photo_id = ?').get(loose)).toEqual({ n: 1 })
    await undo()
    expect(loc.get(loose)).toBeUndefined()
    expect(loc.get(rome[0])).toEqual({ city: 'Rome', source: 'exif', original_lat: null })
    expect(gps(loose)).toEqual({ has_gps: 0, user_rev: 2 })

    expect(await clearLocation([rome[1]])).toBe(1)
    expect(core.sql.q('SELECT count(*) AS n FROM photo_geo WHERE photo_id = ?').get(rome[1])).toEqual({ n: 0 })
    await undo()
    expect(loc.get(rome[1])).toMatchObject({ city: 'Rome' })
  })
})
