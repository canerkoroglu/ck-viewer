import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import { GPX_JOB_MIN, GPX_MISS_REASONS, type GpxFileDTO, type GpxMissReason, type GpxOptions, type GpxPreviewDTO, type GpxTrackDTO } from '@shared/contract/geo'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { JobCancelled, startJob, type JobHandle } from '../scheduler'
import { buildTimeline, GpxError, isValidZone, matchTime, parseGpx, photoUtc, type GpxDoc, type Timeline } from './gpx'
import { geocoder } from './service'
import { setTrackLocations, type TrackFix } from './locations'

/**
 * Geotag from GPX (GEO-09): loaded track sets (kept in memory between preview and apply), matching a selection's
 * capture times against them, and writing the matches through the location edit path (source 'gpx', undoable).
 */

const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_SETS = 4
/** Coordinates drawn per track set (decimated evenly). */
const MAX_LINE_POINTS = 5000
const MAX_MAP_POINTS = 5000
const MAX_MISSES = 300
const JOB_KIND = 'gpx_geotag'

interface TrackSet {
  id: string
  files: GpxFileDTO[]
  docs: GpxDoc[]
  timeline: Timeline
  usedAt: number
}

const sets = new Map<string, TrackSet>()

function fileSummary(name: string, doc: GpxDoc): GpxFileDTO {
  let points = 0
  let timed = 0
  let start: number | null = null
  let end: number | null = null
  for (const s of doc.segments)
    for (const p of s.points) {
      points++
      if (p.t === null) continue
      timed++
      if (start === null || p.t < start) start = p.t
      if (end === null || p.t > end) end = p.t
    }
  return { name, points, timed, segments: doc.segments.length, start, end, error: null }
}

async function readGpx(path: string): Promise<{ file: GpxFileDTO; doc: GpxDoc | null }> {
  const name = basename(path)
  const failed = (error: string) => ({ file: { name, points: 0, timed: 0, segments: 0, start: null, end: null, error }, doc: null })
  const s = await stat(path).catch(() => null)
  if (!s?.isFile()) return failed(t('core.geo.gpx.unreadable'))
  if (s.size > MAX_FILE_BYTES) return failed(t('core.geo.gpx.tooLarge', { mb: MAX_FILE_BYTES / 1024 / 1024 }))
  let xml: string
  try {
    xml = await readFile(path, 'utf8')
  } catch {
    return failed(t('core.geo.gpx.unreadable'))
  }
  try {
    const doc = parseGpx(xml)
    return { file: fileSummary(name, doc), doc }
  } catch (err) {
    if (err instanceof GpxError) return failed(t(err.code === 'notGpx' ? 'core.geo.gpx.notGpx' : 'core.geo.gpx.malformed'))
    throw err
  }
}

function trackDto(set: TrackSet): GpxTrackDTO {
  const tl = set.timeline.points
  const segs = set.docs.flatMap((d) => d.segments)
  const lineSegs = segs.filter((s) => s.kind !== 'wpt' && s.points.length > 1)
  const total = lineSegs.reduce((n, s) => n + s.points.length, 0)
  const step = Math.max(1, Math.ceil(total / MAX_LINE_POINTS))
  const lines = lineSegs.map((s) => {
    const out: [number, number][] = []
    for (let i = 0; i < s.points.length; i += step) out.push([s.points[i].lon, s.points[i].lat])
    const last = s.points[s.points.length - 1]
    if ((s.points.length - 1) % step) out.push([last.lon, last.lat])
    return out
  })
  let bounds: [number, number, number, number] | null = null
  for (const s of segs)
    for (const p of s.points) {
      if (!bounds) bounds = [p.lon, p.lat, p.lon, p.lat]
      else {
        bounds[0] = Math.min(bounds[0], p.lon)
        bounds[1] = Math.min(bounds[1], p.lat)
        bounds[2] = Math.max(bounds[2], p.lon)
        bounds[3] = Math.max(bounds[3], p.lat)
      }
    }
  return { id: set.id, files: set.files, timed: tl.length, start: tl[0]?.t ?? null, end: tl[tl.length - 1]?.t ?? null, lines, bounds }
}

/** Read GPX files (tokens from the open dialog) into a new track set, or add them to `trackId`. */
export async function loadTracks(tokens: string[], trackId?: string): Promise<GpxTrackDTO> {
  const prev = trackId ? sets.get(trackId) : undefined
  if (trackId && !prev) throw new RpcError('NOT_FOUND', t('core.geo.gpx.expired'))
  // Tokens are short-lived: redeem them all before reading (large logs take a while).
  const paths: string[] = []
  for (const token of tokens) {
    const path = await core.main.call<string | null>('main.resolvePathToken', { token })
    if (!path) throw new RpcError('PERMISSION', t('core.library.fileTokenExpired'))
    paths.push(path)
  }
  const read = []
  for (const path of paths) read.push(await readGpx(path))
  const docs = [...(prev?.docs ?? []), ...read.flatMap((r) => (r.doc ? [r.doc] : []))]
  const timeline = buildTimeline(docs)
  const files = [...(prev?.files ?? []), ...read.map((r) => r.file)]
  if (!timeline.points.length) {
    // Nothing usable: name the first unreadable file when none was GPX at all, else explain the missing times.
    const bad = read.every((r) => r.file.error) ? read[0].file : null
    throw new RpcError('VALIDATION', bad ? `${bad.name}: ${bad.error}` : t('core.geo.gpx.noTimes'))
  }
  const set: TrackSet = { id: prev?.id ?? `g${randomBytes(8).toString('hex')}`, files, docs, timeline, usedAt: Date.now() }
  sets.set(set.id, set)
  if (sets.size > MAX_SETS) {
    const oldest = [...sets.values()].sort((a, b) => a.usedAt - b.usedAt)[0]
    sets.delete(oldest.id)
  }
  return trackDto(set)
}

export function closeTracks(trackId: string): void {
  sets.delete(trackId)
}

function trackSet(trackId: string): TrackSet {
  const set = sets.get(trackId)
  if (!set) throw new RpcError('NOT_FOUND', t('core.geo.gpx.expired'))
  set.usedAt = Date.now()
  return set
}

interface PhotoTimeRow {
  id: number
  taken_local: number | null
  taken_offset_min: number | null
  source: string | null
}

export interface MatchOutcome {
  fixes: Map<number, { lat: number; lon: number; ele: number | null; interpolated: boolean }>
  misses: { photoId: number; local: number | null; reason: GpxMissReason }[]
  photoStart: number | null
  photoEnd: number | null
}

/** Match photos against a timeline (no writes). Photos that no longer exist are left out. */
export function matchPhotos(timeline: Timeline, ids: number[], o: GpxOptions): MatchOutcome {
  if (!isValidZone(o.zone)) throw new RpcError('VALIDATION', t('core.geo.gpx.badZone', { zone: o.zone }))
  const out: MatchOutcome = { fixes: new Map(), misses: [], photoStart: null, photoEnd: null }
  const timeOpts = { zone: o.zone, useEmbeddedOffset: o.useEmbeddedOffset, clockOffsetMs: o.clockOffsetSec * 1000 }
  const maxGapMs = o.maxGapSec * 1000
  for (const chunk of chunks(ids)) {
    const rows = core.sql.db
      .prepare<unknown[], PhotoTimeRow>(
        `SELECT p.id, p.taken_local, p.taken_offset_min, l.source FROM photos p LEFT JOIN photo_location l ON l.photo_id = p.id
         WHERE p.id IN (${qs(chunk.length)})`
      )
      .all(...chunk)
    for (const r of rows) {
      const miss = (reason: GpxMissReason) => out.misses.push({ photoId: r.id, local: r.taken_local, reason })
      if (r.source === 'manual' && !(o.replaceExisting && o.replaceManual)) {
        miss('manual')
        continue
      }
      if (r.source !== null && r.source !== 'manual' && !o.replaceExisting) {
        miss('hasLocation')
        continue
      }
      if (r.taken_local === null) {
        miss('noTime')
        continue
      }
      const utc = photoUtc(r.taken_local, r.taken_offset_min, timeOpts)
      if (out.photoStart === null || utc < out.photoStart) out.photoStart = utc
      if (out.photoEnd === null || utc > out.photoEnd) out.photoEnd = utc
      const m = matchTime(timeline, utc, maxGapMs)
      if (m.ok) out.fixes.set(r.id, { lat: m.lat, lon: m.lon, ele: m.ele, interpolated: m.interpolated })
      else miss(m.reason)
    }
  }
  out.misses.sort((a, b) => (a.local ?? Infinity) - (b.local ?? Infinity) || a.photoId - b.photoId)
  return out
}

export function previewTracks(trackId: string, ids: number[], o: GpxOptions): GpxPreviewDTO {
  const m = matchPhotos(trackSet(trackId).timeline, ids, o)
  const unmatched = Object.fromEntries(GPX_MISS_REASONS.map((r) => [r, 0])) as Record<GpxMissReason, number>
  for (const x of m.misses) unmatched[x.reason]++
  let interpolated = 0
  const points: GpxPreviewDTO['points'] = []
  for (const [photoId, f] of m.fixes) {
    if (f.interpolated) interpolated++
    if (points.length < MAX_MAP_POINTS) points.push({ photoId, lat: f.lat, lon: f.lon })
  }
  const shown = m.misses.slice(0, MAX_MISSES)
  const names = new Map<number, string>()
  const shownIds = shown.map((x) => x.photoId)
  if (shownIds.length)
    for (const r of core.sql.db
      .prepare<unknown[], { photo_id: number; name: string }>(
        `SELECT photo_id, name FROM files WHERE role = 'primary' AND photo_id IN (${qs(shownIds.length)})`
      )
      .all(...shownIds))
      names.set(r.photo_id, r.name)
  return {
    total: m.fixes.size + m.misses.length,
    matched: m.fixes.size,
    interpolated,
    unmatched,
    points,
    misses: shown.map((x) => ({ photoId: x.photoId, name: names.get(x.photoId) ?? '', local: x.local, reason: x.reason })),
    photoStart: m.photoStart,
    photoEnd: m.photoEnd
  }
}

/** Write the matches: places looked up first (job-center progress for large sets), then one undoable edit. */
export async function applyTracks(trackId: string, ids: number[], o: GpxOptions): Promise<{ count: number; cancelled: boolean }> {
  const m = matchPhotos(trackSet(trackId).timeline, ids, o)
  if (!m.fixes.size) return { count: 0, cancelled: false }
  const total = m.fixes.size
  const job: JobHandle | null = total >= GPX_JOB_MIN ? startJob(JOB_KIND, { label: t('core.geo.jobs.geotagGpx'), total: total + 1 }) : null
  try {
    const geo = geocoder()
    const fixes = new Map<number, TrackFix>()
    let done = 0
    for (const chunk of chunks([...m.fixes])) {
      await job?.checkpoint()
      for (const [id, f] of chunk) fixes.set(id, { lat: f.lat, lon: f.lon, alt: f.ele, place: geo?.reverse(f.lat, f.lon) ?? null })
      done += chunk.length
      job?.update({ done })
    }
    await job?.checkpoint()
    const count = await setTrackLocations(fixes, t('core.geo.undo.geotagGpx', { count: fixes.size }))
    return { count, cancelled: false }
  } catch (err) {
    if (err instanceof JobCancelled) return { count: 0, cancelled: true }
    throw err
  } finally {
    job?.end()
  }
}
