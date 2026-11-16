import Database from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RECENT_VIEWED_MAX, type QuerySpec, type SortKey } from '@shared/query'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { idsOf, openQuery, recordView, yearCounts } from '../src/core/query'
import { writeMetadata } from '../src/core/tasks/media-tasks'
import type { MetadataRecord } from '../src/media/metadata'

/** Browse features on an in-memory catalog: extra sort keys, Recently Viewed cap, Years counts, GPS direction (BRW/COL/GEO). */

const APP = join(__dirname, '..')

function setup(): void {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const dir = join(APP, 'migrations')
  const names = readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.startsWith('9999_'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))))
  core.sql = new Sql(db)
  core.sql.q(`INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/lib', 'Library', 0)`).run()
  core.sql.q(`INSERT INTO folders(id, root_id, rel_path, name) VALUES (1, 1, '', ''), (2, 1, 'a', 'a'), (3, 1, 'b', 'b')`).run()
}

let seq = 0
function photo(p: {
  name: string
  t?: number | null
  w?: number
  h?: number
  label?: string | null
  flag?: 'pick' | 'reject' | null
  folder?: number
  hidden?: boolean
  meta?: { make?: string; model?: string; lens?: string; iso?: number; f?: number; focal?: number; exposure?: number }
}): number {
  const ext = p.name.split('.').pop()!.toLowerCase()
  const id = Number(
    core.sql
      .q(
        `INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, width, height, color_label, flag, hidden)
         VALUES (?, 'image', ?, 0, 0, ?, ?, ?, ?, ?, ?)`
      )
      .run(`u${++seq}`, ext, p.t ?? null, p.w ?? null, p.h ?? null, p.label ?? null, p.flag ?? null, p.hidden ? 1 : 0).lastInsertRowid
  )
  core.sql
    .q(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?, ?, 'primary', ?, ?, ?, 100, 0, 0)`)
    .run(p.folder ?? 1, id, p.name, p.name.toLowerCase(), ext)
  if (p.meta)
    core.sql
      .q(
        `INSERT INTO photo_metadata(photo_id, camera_make, camera_model, lens_model, iso, f_number, focal_mm, exposure_s, extracted_with, extracted_at)
         VALUES (?,?,?,?,?,?,?,?, 'test', 0)`
      )
      .run(
        id,
        p.meta.make ?? null,
        p.meta.model ?? null,
        p.meta.lens ?? null,
        p.meta.iso ?? null,
        p.meta.f ?? null,
        p.meta.focal ?? null,
        p.meta.exposure ?? null
      )
  return id
}

const signal = new AbortController().signal
async function ids(spec: Omit<QuerySpec, 'collapseStacks'>): Promise<number[]> {
  const r = await openQuery({ ...spec, collapseStacks: false }, signal)
  return idsOf(r.queryId)
}
const ALL = { kind: 'builtin', key: 'all' } as const
const sorted = (key: SortKey, dir: 'asc' | 'desc') => ids({ source: ALL, sort: { key, dir } })

function record(over: Partial<MetadataRecord>): MetadataRecord {
  const base = {
    width: 4000,
    height: 3000,
    orientation: 1,
    durationMs: null,
    takenLocal: null,
    takenOffsetMin: null,
    takenSource: null,
    make: 'Canon',
    model: 'EOS R5',
    lens: null,
    serial: null,
    exposure: null,
    fNumber: null,
    iso: null,
    focal: null,
    focal35: null,
    flash: null,
    bias: null,
    metering: null,
    whiteBalance: null,
    colorSpace: null,
    icc: null,
    bitDepth: null,
    gps: null,
    creator: null,
    copyright: null,
    headline: null,
    title: null,
    description: null,
    iptcCity: null,
    iptcState: null,
    iptcCountry: null,
    software: null,
    rating: null,
    label: null,
    pick: null,
    keywords: [],
    hierarchical: [],
    regions: [],
    raw: {},
    owned: { embedded: {}, sidecar: null },
    extractedWith: 'test'
  }
  // Fields added to the record by other features keep their defaults (null) here.
  return { ...base, ...over } as unknown as MetadataRecord
}

describe('browse query engine', () => {
  it('sorts by dimensions, label, flag, type, camera, lens, ISO, aperture, focal length and folder, empty values last', async () => {
    setup()
    const a = photo({
      name: 'a.jpg',
      t: 1,
      w: 6000,
      h: 4000,
      label: 'blue',
      flag: 'pick',
      folder: 3,
      meta: { make: 'Sony', model: 'A7 IV', lens: 'FE 50mm', iso: 800, f: 1.8, focal: 50 }
    })
    const b = photo({
      name: 'b.heic',
      t: 2,
      w: 1000,
      h: 1000,
      label: 'red',
      folder: 2,
      meta: { make: 'Apple', model: 'iPhone 16', lens: 'Main', iso: 64, f: 1.6, focal: 6 }
    })
    const c = photo({ name: 'c.png', t: 3, w: 3000, h: 2000, flag: 'reject', folder: 1, meta: { make: 'Canon', model: 'EOS R5', iso: 3200, f: 8, focal: 200 } })
    const d = photo({ name: 'd.jpg', t: 4 }) // no dimensions, label, camera metadata

    expect(await sorted('pixels', 'desc')).toEqual([a, c, b, d])
    expect(await sorted('pixels', 'asc')).toEqual([b, c, a, d])
    expect(await sorted('label', 'asc')).toEqual([b, a, d, c])
    expect(await sorted('flag', 'desc')).toEqual([a, d, b, c])
    expect(await sorted('type', 'asc')).toEqual([b, d, a, c])
    expect(await sorted('camera', 'asc')).toEqual([b, c, a, d])
    expect(await sorted('camera', 'desc')).toEqual([a, c, b, d])
    expect(await sorted('lens', 'asc')).toEqual([a, b, d, c])
    expect(await sorted('iso', 'desc')).toEqual([c, a, b, d])
    expect(await sorted('aperture', 'asc')).toEqual([b, a, c, d])
    expect(await sorted('focal', 'desc')).toEqual([c, a, b, d])
    expect(await sorted('folder', 'asc')).toEqual([c, d, b, a])
  })

  it('Recently Viewed holds the last RECENT_VIEWED_MAX views, newest first', async () => {
    setup()
    const all = Array.from({ length: RECENT_VIEWED_MAX + 20 }, (_, i) => photo({ name: `p${i}.jpg`, t: i }))
    all.forEach((id, i) => recordView(id, 1_000 + i))
    const viewed = core.sql.val('SELECT count(*) FROM photos WHERE last_viewed_at IS NOT NULL')
    expect(viewed).toBe(RECENT_VIEWED_MAX)
    const recent = await ids({ source: { kind: 'builtin', key: 'recent_viewed' } })
    expect(recent).toHaveLength(RECENT_VIEWED_MAX)
    expect(recent[0]).toBe(all.at(-1))
    expect(recent).not.toContain(all[19])
    expect(recent).toContain(all[20])

    // Even without pruning (views stamped directly), the source is capped.
    core.sql.q('UPDATE photos SET last_viewed_at = id').run()
    expect(await ids({ source: { kind: 'builtin', key: 'recent_viewed' } })).toHaveLength(RECENT_VIEWED_MAX)
  })

  it('counts photos per year taken for the Years collection', () => {
    setup()
    photo({ name: 'x.jpg', t: Date.UTC(2023, 0, 1) })
    photo({ name: 'y.jpg', t: Date.UTC(2023, 11, 31, 23, 59) })
    photo({ name: 'z.jpg', t: Date.UTC(2025, 6, 4) })
    photo({ name: 'h.jpg', t: Date.UTC(2025, 6, 5), hidden: true })
    photo({ name: 'n.jpg', t: null })
    expect(yearCounts()).toEqual([
      { year: 2025, count: 1 },
      { year: 2023, count: 2 }
    ])
  })

  it('stores the GPS image direction normalized to [0, 360) and filters on it', async () => {
    setup()
    const north = photo({ name: 'n.jpg', t: 1 })
    const east = photo({ name: 'e.jpg', t: 2 })
    const none = photo({ name: 'x.jpg', t: 3 })
    writeMetadata(north, record({ gps: { lat: 45, lon: 7, alt: null, dir: 365.5 } }))
    writeMetadata(east, record({ gps: { lat: 45, lon: 7, alt: null, dir: 90 } }))
    writeMetadata(none, record({ gps: null }))
    const dir = (id: number) => core.sql.val<number | null>('SELECT gps_dir FROM photo_metadata WHERE photo_id = ?', id)
    expect(dir(north)).toBeCloseTo(5.5)
    expect(dir(east)).toBe(90)
    expect(dir(none)).toBeNull()

    const where = (value: [number, number]) => ids({ source: ALL, rules: { field: 'direction', cmp: 'between', value } })
    expect(await where([80, 100])).toEqual([east])
    // A range through north wraps.
    expect(await where([350, 10])).toEqual([north])
    expect(await ids({ source: ALL, rules: { field: 'direction', cmp: 'is_null', value: null } })).toEqual([none])
  })
})
