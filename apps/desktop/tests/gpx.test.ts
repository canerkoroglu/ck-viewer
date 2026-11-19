import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { GpxOptions } from '@shared/contract/geo'
import { core } from '../src/core/ctx'
import { buildTimeline, GpxError, matchTime, parseGpx, parseIsoTime, photoUtc, wallToUtc, zoneOffsetMin, isValidZone } from '../src/core/geo/gpx'
import { applyTracks, closeTracks, loadTracks, previewTracks } from '../src/core/geo/geotag'
import { revertLocation } from '../src/core/geo/locations'
import { loadXmpState } from '../src/core/xmp/state'
import { cancelJob } from '../src/core/scheduler'
import { undo } from '../src/core/undo'
import { fixedOffsetMin, fixedZones, formatClockOffset, parseClockOffset } from '../src/renderer/src/features/map/gpx'
import { createCatalog, type TestCatalog } from './importers-helpers'

/** Geotag from GPX (GEO-09): parser fixtures, time matching, and apply + undo on a catalog. */

const GPX11 = `<?xml version="1.0" encoding="UTF-8"?>
<!-- exported by a watch -->
<gpx version="1.1" creator="Watch &amp; Co" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata><name>Morning</name><time>2024-07-01T09:59:00Z</time></metadata>
  <wpt lat="52.6" lon="13.5"><name>Café</name><time>2024-07-01T12:00:00Z</time></wpt>
  <wpt lat="52.7" lon="13.6"><name>No time</name></wpt>
  <trk>
    <name><![CDATA[Walk <1>]]></name>
    <trkseg>
      <trkpt lat="52.5" lon="13.4"><ele>34.0</ele><time>2024-07-01T10:00:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>90</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat='52.501' lon='13.4'><ele>36</ele><time>2024-07-01T10:01:00.500Z</time></trkpt>
      <trkpt lat="52.502" lon="13.4"/>
    </trkseg>
    <trkseg>
      <trkpt lat="52.6" lon="13.4"><time>2024-07-01T12:00:00+02:00</time></trkpt>
      <trkpt lat="bad" lon="13.4"><time>2024-07-01T10:30:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`

const GPX10 = `<?xml version="1.0"?>
<!DOCTYPE gpx [ <!ENTITY x "y"> ]>
<gpx version="1.0" creator="GPSBabel" xmlns="http://www.topografix.com/GPX/1/0">
  <time>2024-07-01T10:00:00Z</time>
  <rte><name>Route</name>
    <rtept lat="48.1" lon="11.5"><ele>520</ele><time>2024-07-01T08:00:00Z</time></rtept>
    <rtept lat="48.2" lon="11.6"><time>2024-07-01T08:10:00Z</time></rtept>
  </rte>
  <trk><name>Legacy</name>
    <trkpt lat="48.3" lon="11.7"><time>2024-07-01T09:00:00Z</time><course>12</course><speed>1.2</speed></trkpt>
    <trkpt lat="48.4" lon="11.8"><time>2024-07-01T09:01:00Z</time></trkpt>
  </trk>
</gpx>`

const T = (iso: string) => Date.parse(iso)

describe('GPX parsing', () => {
  it('reads GPX 1.1 tracks with several segments, waypoints, elevation and points without time', () => {
    const doc = parseGpx(GPX11)
    expect(doc).toMatchObject({ version: '1.1', creator: 'Watch & Co' })
    expect(doc.segments.map((s) => [s.kind, s.name, s.points.length])).toEqual([
      ['wpt', 'Café', 1],
      ['wpt', 'No time', 1],
      ['trk', 'Walk <1>', 3],
      ['trk', 'Walk <1>', 1] // the point with an invalid latitude is dropped
    ])
    const [a, b, c] = doc.segments[2].points
    expect(a).toEqual({ lat: 52.5, lon: 13.4, ele: 34, t: T('2024-07-01T10:00:00Z') })
    expect(b.t).toBe(T('2024-07-01T10:01:00.500Z'))
    expect(c).toEqual({ lat: 52.502, lon: 13.4, ele: null, t: null })
    expect(doc.segments[3].points[0].t).toBe(T('2024-07-01T10:00:00Z')) // +02:00 offset honoured
    expect(doc.segments[1].points[0].t).toBeNull()
  })

  it('reads GPX 1.0 routes and track points directly inside trk', () => {
    const doc = parseGpx(GPX10)
    expect(doc.version).toBe('1.0')
    expect(doc.segments.map((s) => [s.kind, s.name, s.points.length])).toEqual([
      ['rte', 'Route', 2],
      ['trk', 'Legacy', 2]
    ])
    expect(doc.segments[0].points[0]).toEqual({ lat: 48.1, lon: 11.5, ele: 520, t: T('2024-07-01T08:00:00Z') })
  })

  it('keeps the complete points of a truncated log and rejects non-GPX', () => {
    const cut = GPX11.slice(0, GPX11.indexOf("<trkpt lat='52.501'") + 40)
    expect(parseGpx(cut).segments.find((s) => s.kind === 'trk')?.points).toHaveLength(1)
    expect(() => parseGpx('<kml><Document/></kml>')).toThrow(GpxError)
    expect(() => parseGpx('just text')).toThrow(GpxError)
    expect(() => parseGpx('<gpx><trk></wpt></gpx>')).toThrow(GpxError)
  })

  it('parses ISO times leniently', () => {
    expect(parseIsoTime('2024-07-01T10:00:00Z')).toBe(T('2024-07-01T10:00:00Z'))
    expect(parseIsoTime('2024-07-01T10:00:00')).toBe(T('2024-07-01T10:00:00Z')) // no zone: UTC
    expect(parseIsoTime('2024-07-01T10:00:00.123456-0330')).toBe(T('2024-07-01T13:30:00.123Z'))
    expect(parseIsoTime('2024-13-01T10:00:00Z')).toBeNull()
    expect(parseIsoTime('yesterday')).toBeNull()
  })
})

describe('matching photo times', () => {
  const tl = buildTimeline([parseGpx(GPX11)])
  const gap = 5 * 60000

  it('orders timed points across segments, skips untimed ones and keeps segments for interpolation', () => {
    expect(tl.points.map((p) => p.t)).toEqual([T('2024-07-01T10:00:00Z'), T('2024-07-01T10:00:00Z'), T('2024-07-01T10:01:00.500Z'), T('2024-07-01T12:00:00Z')])
    expect(tl.segments.map((s) => s.length)).toEqual([2]) // waypoints and the 1-point segment only snap
  })

  it('interpolates within a segment and snaps to the nearest point otherwise', () => {
    const mid = matchTime(tl, T('2024-07-01T10:00:30.250Z'), gap)
    expect(mid).toMatchObject({ ok: true, interpolated: true, lon: 13.4 })
    if (!mid.ok) throw new Error('no match')
    expect(mid.lat).toBeCloseTo(52.5005, 6)
    expect(mid.ele).toBeCloseTo(35, 6)
    // 3 min after the last point of the first segment: nearest point within the gap.
    expect(matchTime(tl, T('2024-07-01T10:04:00Z'), gap)).toMatchObject({ ok: true, interpolated: false, lat: 52.501 })
    expect(matchTime(tl, T('2024-07-01T11:00:00Z'), gap)).toEqual({ ok: false, reason: 'gap' })
    expect(matchTime(tl, T('2024-07-01T09:50:00Z'), gap)).toEqual({ ok: false, reason: 'beforeTrack' })
    expect(matchTime(tl, T('2024-07-01T12:06:00Z'), gap)).toEqual({ ok: false, reason: 'afterTrack' })
    // Route points 10 min apart: snapped with a 5-min gap, interpolated with a 10-min one (elevation from the side that has it).
    const legacy = buildTimeline([parseGpx(GPX10)])
    expect(matchTime(legacy, T('2024-07-01T08:04:00Z'), gap)).toMatchObject({ ok: true, interpolated: false, lat: 48.1 })
    expect(matchTime(legacy, T('2024-07-01T08:05:00Z'), 600000)).toMatchObject({ ok: true, interpolated: true, ele: 520 })
    const r = matchTime(legacy, T('2024-07-01T08:05:00Z'), 600000)
    expect(r.ok && r.lat).toBeCloseTo(48.15, 6)
    // Never across segments (route 08:10 → track 09:00), even with a huge tolerance: nearest point instead.
    expect(matchTime(legacy, T('2024-07-01T08:20:00Z'), 3600000)).toMatchObject({ ok: true, interpolated: false, lat: 48.2 })
  })

  it('interpolates the short way across the antimeridian', () => {
    const line = buildTimeline([
      {
        version: '1.1',
        creator: null,
        segments: [
          {
            kind: 'trk',
            name: null,
            points: [
              { lat: 0, lon: 179.9, ele: null, t: 0 },
              { lat: 0, lon: -179.9, ele: null, t: 60000 }
            ]
          }
        ]
      }
    ])
    const m = matchTime(line, 15000, gap)
    expect(m.ok && Math.abs(m.lon)).toBeCloseTo(179.95, 6)
  })

  it('converts photo wall-clock times to UTC with zones, embedded offsets and the clock offset', () => {
    const wall = Date.UTC(2024, 6, 1, 12, 0) // 12:00 on the camera
    expect(isValidZone('Europe/Berlin') && isValidZone('UTC+05:30') && isValidZone('UTC−03:00')).toBe(true)
    expect(isValidZone('Mars/Base')).toBe(false)
    expect(zoneOffsetMin('Europe/Berlin', T('2024-07-01T10:00:00Z'))).toBe(120)
    expect(zoneOffsetMin('Europe/Berlin', T('2024-01-01T10:00:00Z'))).toBe(60)
    expect(wallToUtc(wall, 'Europe/Berlin')).toBe(T('2024-07-01T10:00:00Z'))
    expect(wallToUtc(Date.UTC(2024, 0, 1, 12), 'Europe/Berlin')).toBe(T('2024-01-01T11:00:00Z'))
    expect(wallToUtc(wall, 'UTC−03:30')).toBe(T('2024-07-01T15:30:00Z'))
    const o = { zone: 'America/New_York', useEmbeddedOffset: true, clockOffsetMs: 0 }
    expect(photoUtc(wall, 120, o)).toBe(T('2024-07-01T10:00:00Z'))
    expect(photoUtc(wall, null, o)).toBe(T('2024-07-01T16:00:00Z'))
    expect(photoUtc(wall, 120, { ...o, useEmbeddedOffset: false })).toBe(T('2024-07-01T16:00:00Z'))
    expect(photoUtc(wall, 120, { ...o, clockOffsetMs: -90000 })).toBe(T('2024-07-01T09:58:30Z'))
  })
})

describe('sheet helpers', () => {
  it('parses and formats camera clock offsets', () => {
    expect(parseClockOffset('+1:02:03')).toBe(3723)
    expect(parseClockOffset('−0:05:00')).toBe(-300)
    expect(parseClockOffset('-2:30')).toBe(-150) // minutes:seconds
    expect(parseClockOffset('90')).toBe(90)
    expect(parseClockOffset('1:75')).toBeNull()
    expect(parseClockOffset('abc')).toBeNull()
    expect(formatClockOffset(3723)).toBe('+1:02:03')
    expect(formatClockOffset(-150)).toBe('−0:02:30')
    expect(formatClockOffset(0)).toBe('0:00:00')
  })
  it('offers fixed offsets the core accepts', () => {
    const zones = fixedZones()
    expect(zones).toContain('UTC')
    expect(zones).toContain('UTC+05:45')
    expect(zones).toContain('UTC−09:30')
    for (const z of zones) expect(isValidZone(z), z).toBe(true)
    expect(fixedOffsetMin('UTC−03:30')).toBe(-210)
    expect(fixedOffsetMin('Europe/Rome')).toBeNull()
  })
})

// ---- Catalog: preview, apply, undo --------------------------------------------------------------------------------

/** Berlin walk: 10:00–10:10 UTC, one point a minute, 0.001° north per minute. */
function walk(): string {
  const pts = Array.from({ length: 11 }, (_, i) => {
    const time = new Date(T('2024-07-01T10:00:00Z') + i * 60000).toISOString()
    return `<trkpt lat="${(52.5 + i * 0.001).toFixed(3)}" lon="13.4"><ele>${30 + i}</ele><time>${time}</time></trkpt>`
  })
  return `<gpx version="1.1" creator="test"><trk><trkseg>${pts.join('')}</trkseg></trk></gpx>`
}

let uuid = 0
function addPhoto(taken: number | null, offsetMin: number | null, loc?: { lat: number; lon: number; source: 'exif' | 'manual' }): number {
  const id = Number(
    core.sql
      .q(
        `INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, taken_offset_min, has_gps) VALUES (?, 'image', 'jpeg', 0, 0, ?, ?, ?)`
      )
      .run(`g${++uuid}`, taken, offsetMin, loc ? 1 : 0).lastInsertRowid
  )
  if (loc) {
    core.sql.q(`INSERT INTO photo_location(photo_id, lat, lon, source) VALUES (?,?,?,?)`).run(id, loc.lat, loc.lon, loc.source)
    core.sql.q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)').run(id, loc.lat, loc.lat, loc.lon, loc.lon)
  }
  return id
}

const wall = (h: number, m: number, s = 0) => Date.UTC(2024, 6, 1, h, m, s)
const OPTS: GpxOptions = { zone: 'Europe/Berlin', useEmbeddedOffset: true, clockOffsetSec: 0, maxGapSec: 300, replaceExisting: false, replaceManual: false }

describe('geotag from GPX on a catalog', () => {
  let cat: TestCatalog
  let dir: string
  let file: string
  beforeAll(() => {
    cat = createCatalog(true)
    core.env = {
      userData: '/tmp',
      resources: join(__dirname, '..', 'resources'),
      catalogDir: '/tmp',
      cacheDir: '/tmp',
      modelsDir: '/tmp',
      logsDir: '/tmp',
      dev: false
    }
    dir = mkdtempSync(join(tmpdir(), 'ck-gpx-'))
    file = join(dir, 'walk.gpx')
    writeFileSync(file, walk())
    writeFileSync(join(dir, 'notes.gpx'), 'not xml at all')
    // Path tokens: the test hands out the path itself as the token.
    vi.spyOn(core.main, 'call').mockImplementation((async (method: string, params: { token: string }) =>
      method === 'main.resolvePathToken' ? join(dir, params.token) : null) as never)
  })
  afterAll(() => {
    vi.restoreAllMocks()
    cat.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })

  it('loads files, previews, applies with interpolation, skips existing/manual locations and undoes', async () => {
    const offset = addPhoto(wall(12, 5, 30), 120) // own offset: 10:05:30Z
    const zoned = addPhoto(wall(12, 2, 30), null) // Berlin summer time: 10:02:30Z
    const camera = addPhoto(wall(12, 3), 120, { lat: 40, lon: -3, source: 'exif' })
    const manual = addPhoto(wall(12, 3), 120, { lat: 41, lon: 2, source: 'manual' })
    const late = addPhoto(wall(13, 0), 120)
    const undated = addPhoto(null, null)
    const ids = [offset, zoned, camera, manual, late, undated]
    const sel = { include: ids }

    const track = await loadTracks(['walk.gpx', 'notes.gpx'])
    expect(track).toMatchObject({ timed: 11, start: T('2024-07-01T10:00:00Z'), end: T('2024-07-01T10:10:00Z') })
    expect(track.files.map((f) => [f.name, f.timed, f.error])).toEqual([
      ['walk.gpx', 11, null],
      ['notes.gpx', 0, 'Not a GPX file']
    ])
    expect(track.lines[0]).toHaveLength(11)
    expect(track.bounds).toEqual([13.4, 52.5, 13.4, 52.51])
    await expect(loadTracks(['notes.gpx'])).rejects.toThrow(/notes\.gpx: Not a GPX file/)

    const preview = previewTracks(track.id, sel.include, OPTS)
    expect(preview).toMatchObject({
      total: 6,
      matched: 2,
      interpolated: 2,
      unmatched: { hasLocation: 1, manual: 1, afterTrack: 1, noTime: 1, beforeTrack: 0, gap: 0 },
      photoStart: T('2024-07-01T10:02:30Z'),
      photoEnd: T('2024-07-01T11:00:00Z')
    })
    expect(preview.misses.map((m) => [m.photoId, m.reason])).toEqual([
      [camera, 'hasLocation'],
      [manual, 'manual'],
      [late, 'afterTrack'],
      [undated, 'noTime']
    ])

    expect(await applyTracks(track.id, ids, OPTS)).toEqual({ count: 2, cancelled: false })
    const loc = core.sql.q<{ lat: number; lon: number; alt: number | null; source: string; original_lat: number | null }>(
      'SELECT lat, lon, alt, source, original_lat FROM photo_location WHERE photo_id = ?'
    )
    const a = loc.get(offset)!
    expect(a.source).toBe('gpx')
    expect(a.lat).toBeCloseTo(52.5055, 6)
    expect(a.alt).toBeCloseTo(35.5, 6)
    expect(loc.get(zoned)?.lat).toBeCloseTo(52.5025, 6)
    expect(loc.get(camera)).toMatchObject({ source: 'exif', lat: 40 })
    expect(loc.get(manual)).toMatchObject({ source: 'manual', lat: 41 })
    expect(core.sql.q('SELECT has_gps, user_rev FROM photos WHERE id = ?').get(offset)).toEqual({ has_gps: 1, user_rev: 1 })
    expect(core.sql.val('SELECT count(*) FROM photo_geo WHERE photo_id = ?', offset)).toBe(1)
    // XMP sync writes GPX positions like manual ones.
    expect(loadXmpState(core.sql.db, offset)?.state.gps).toEqual({ lat: a.lat, lon: 13.4, alt: a.alt })

    await undo()
    expect(loc.get(offset)).toBeUndefined()
    expect(loc.get(zoned)).toBeUndefined()
    expect(core.sql.q('SELECT has_gps FROM photos WHERE id = ?').get(zoned)).toEqual({ has_gps: 0 })

    // Opt-in: camera locations are replaced (kept for Revert); manual ones only with the second switch.
    const replace = { ...OPTS, replaceExisting: true }
    expect(previewTracks(track.id, ids, replace)).toMatchObject({ matched: 3, unmatched: { manual: 1 } })
    expect(previewTracks(track.id, ids, { ...replace, replaceManual: true }).matched).toBe(4)
    expect(await applyTracks(track.id, ids, replace)).toEqual({ count: 3, cancelled: false })
    expect(loc.get(camera)).toMatchObject({ source: 'gpx', original_lat: 40 })
    expect(loc.get(manual)).toMatchObject({ source: 'manual' })
    expect(await revertLocation([camera])).toBe(1)
    expect(loc.get(camera)).toMatchObject({ source: 'exif', lat: 40, original_lat: null })

    // The late photo (11:00Z) taken with a camera clock 55 min fast lands on the track (10:05Z).
    expect(previewTracks(track.id, [late], { ...OPTS, clockOffsetSec: -55 * 60 })).toMatchObject({ matched: 1, interpolated: 0 })
    expect(() => previewTracks(track.id, ids, { ...OPTS, zone: 'Nowhere/City' })).toThrow(/Unknown time zone/)

    closeTracks(track.id)
    expect(() => previewTracks(track.id, ids, OPTS)).toThrow(/no longer loaded/)
  })

  it('applies large selections as a cancellable job with one undo step', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => addPhoto(wall(12, 0, i * 2), 120))
    const track = await loadTracks(['walk.gpx'])
    const before = core.sql.val(`SELECT count(*) FROM photo_location WHERE source = 'gpx'`)
    const run = applyTracks(track.id, ids, OPTS)
    cancelJob('gpx_geotag')
    expect(await run).toEqual({ count: 0, cancelled: true })
    expect(core.sql.val(`SELECT count(*) FROM photo_location WHERE source = 'gpx'`)).toBe(before)

    expect(await applyTracks(track.id, ids, OPTS)).toEqual({ count: 250, cancelled: false })
    expect(core.sql.val(`SELECT count(*) FROM photo_location WHERE source = 'gpx' AND photo_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))).toBe(
      250
    )
    await undo()
    expect(core.sql.val(`SELECT count(*) FROM photo_location WHERE photo_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))).toBe(0)
  })
})
