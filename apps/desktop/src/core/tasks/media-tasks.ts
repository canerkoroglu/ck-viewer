import { deflateSync } from 'node:zlib'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { THUMB_TIERS } from '../db'
import { registerTask, settled } from '../scheduler'
import { decodeInput, dropAnalysis, locateMany, putAnalysis, wantsAnalysis } from '../photos'
import type { MetadataRecord } from '../../media/metadata'
import type { RenderResult } from '../../media'
import { log } from '../../node/log'
import { qs } from '../util'
import { importFromFile } from '../shows/store'
import { setting } from '../settings'
import type { ColorLabel } from '@shared/types'
import type { Exposure } from '@shared/exposure'
import { swapsAxes } from '@shared/rotation'
import { flushAdoptions, noteSidecarOrientation } from '../rotation'

/** Core tasks backed by the Media process: metadata extraction and thumbnail rendering. */

export const METADATA_VERSION = '1'
export const THUMB_VERSION = '1'

const changedIds = new Set<number>()
let changedTimer: ReturnType<typeof setTimeout> | null = null
/** Batches photo.changed events so the grid refreshes tiles at most ~3×/s. */
export function notifyChanged(ids: number[]): void {
  for (const id of ids) changedIds.add(id)
  if (changedTimer) return
  changedTimer = setTimeout(() => {
    changedTimer = null
    const list = [...changedIds]
    changedIds.clear()
    core.emit('photo.changed', { ids: list })
  }, 300)
}

/** GPSImgDirection → indexed `photo_metadata.gps_dir` in [0, 360) (GEO-01); junk values are dropped. */
export function gpsDirection(dir: number | null | undefined): number | null {
  if (dir === null || dir === undefined || !Number.isFinite(dir)) return null
  return ((dir % 360) + 360) % 360
}

/** Store one extracted record (catalog columns, location, raw tags); true on the photo's first extraction. */
export function writeMetadata(photoId: number, r: MetadataRecord): boolean {
  const now = Date.now()
  const prev = core.sql.get<{ user_rev: number; taken_source: string | null; rotation: number }>(
    'SELECT user_rev, taken_source, rotation FROM photos WHERE id = ?',
    photoId
  )
  if (!prev) return false
  noteSidecarOrientation(photoId, r.orientation, r.xmpOrientation)
  // ExifTool sizes are the file's display size; the catalog keeps them in the user-rotated frame.
  const [width, height] = swapsAxes(prev.rotation) ? [r.height, r.width] : [r.width, r.height]
  const first = !core.sql.val('SELECT 1 FROM photo_metadata WHERE photo_id = ?', photoId)
  core.sql
    .q(
      `INSERT INTO photo_metadata(photo_id, camera_make, camera_model, lens_model, serial, exposure_s, f_number, iso, focal_mm, focal_35mm,
        flash, exposure_bias, metering, white_balance, color_space, icc_desc, bit_depth, gps_lat, gps_lon, gps_alt, gps_dir,
        creator, copyright, headline, iptc_city, iptc_state, iptc_country, software, extracted_with, extracted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(photo_id) DO UPDATE SET camera_make=excluded.camera_make, camera_model=excluded.camera_model, lens_model=excluded.lens_model,
        serial=excluded.serial, exposure_s=excluded.exposure_s, f_number=excluded.f_number, iso=excluded.iso, focal_mm=excluded.focal_mm,
        focal_35mm=excluded.focal_35mm, flash=excluded.flash, exposure_bias=excluded.exposure_bias, metering=excluded.metering,
        white_balance=excluded.white_balance, color_space=excluded.color_space, icc_desc=excluded.icc_desc, bit_depth=excluded.bit_depth,
        gps_lat=excluded.gps_lat, gps_lon=excluded.gps_lon, gps_alt=excluded.gps_alt, gps_dir=excluded.gps_dir, creator=excluded.creator,
        copyright=excluded.copyright, headline=excluded.headline, iptc_city=excluded.iptc_city, iptc_state=excluded.iptc_state,
        iptc_country=excluded.iptc_country, software=excluded.software, extracted_with=excluded.extracted_with, extracted_at=excluded.extracted_at`
    )
    .run(
      photoId,
      r.make,
      r.model,
      r.lens,
      r.serial,
      r.exposure,
      r.fNumber,
      r.iso,
      r.focal,
      r.focal35,
      r.flash,
      r.bias,
      r.metering,
      r.whiteBalance,
      r.colorSpace,
      r.icc,
      r.bitDepth,
      r.gps?.lat ?? null,
      r.gps?.lon ?? null,
      r.gps?.alt ?? null,
      gpsDirection(r.gps?.dir),
      r.creator,
      r.copyright,
      r.headline,
      r.iptcCity,
      r.iptcState,
      r.iptcCountry,
      r.software,
      r.extractedWith,
      now
    )
  const keepTaken = prev.taken_source === 'user'
  // Sizes/durations measured by the decoder (RAW sensor decode, ImageIO, AVFoundation) beat ExifTool's header values.
  core.sql
    .q(
      `UPDATE photos SET
        width = CASE WHEN decoder IN ('raw','imageio','video') AND width IS NOT NULL THEN width ELSE coalesce(?, width) END,
        height = CASE WHEN decoder IN ('raw','imageio','video') AND height IS NOT NULL THEN height ELSE coalesce(?, height) END,
        orientation = ?,
        duration_ms = CASE WHEN decoder = 'video' AND duration_ms IS NOT NULL THEN duration_ms ELSE ? END,
        taken_local = CASE WHEN ? THEN taken_local ELSE coalesce(?, taken_local) END,
        taken_offset_min = CASE WHEN ? THEN taken_offset_min ELSE ? END,
        taken_source = CASE WHEN ? THEN taken_source ELSE coalesce(?, taken_source) END,
        updated_at = ? WHERE id = ?`
    )
    .run(
      width,
      height,
      r.orientation,
      r.durationMs,
      keepTaken ? 1 : 0,
      r.takenLocal,
      keepTaken ? 1 : 0,
      r.takenOffsetMin,
      keepTaken ? 1 : 0,
      r.takenSource,
      now,
      photoId
    )
  // XMP user state (rating/label/pick/title/caption/creator/copyright, event details) is imported only while the catalog holds no user edits (META-06).
  if (prev.user_rev === 0) {
    importFromFile(photoId, r.owned)
    // digiKam PickLabel: 0 none, 1 rejected, 2 pending, 3 accepted.
    const reject = r.rating === -1 || r.pick === 1
    const label = r.label ? mapLabel(r.label) : null
    core.sql
      .q(
        `UPDATE photos SET rating = ?, color_label = coalesce(?, color_label), flag = ?, title = coalesce(?, title), caption = coalesce(?, caption),
          creator = coalesce(?, creator), copyright = coalesce(?, copyright) WHERE id = ?`
      )
      .run(
        r.rating && r.rating > 0 ? r.rating : 0,
        label,
        reject ? 'reject' : r.pick === 3 ? 'pick' : null,
        r.title,
        r.description,
        r.creator,
        r.copyright,
        photoId
      )
  }
  // Effective location: never overrides a manual/GPX location.
  const loc = core.sql.get<{ source: string }>('SELECT source FROM photo_location WHERE photo_id = ?', photoId)
  if (r.gps && (!loc || loc.source === 'exif' || loc.source === 'xmp')) {
    core.sql
      .q(
        `INSERT INTO photo_location(photo_id, lat, lon, alt, source, geocoded) VALUES (?,?,?,?, 'exif', 0)
         ON CONFLICT(photo_id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, alt = excluded.alt, source = 'exif',
           geocoded = CASE WHEN photo_location.lat = excluded.lat AND photo_location.lon = excluded.lon THEN photo_location.geocoded ELSE 0 END`
      )
      .run(photoId, r.gps.lat, r.gps.lon, r.gps.alt)
    core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?').run(photoId)
    core.sql
      .q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)')
      .run(photoId, r.gps.lat, r.gps.lat, r.gps.lon, r.gps.lon)
    core.sql.q('UPDATE photos SET has_gps = 1 WHERE id = ?').run(photoId)
  } else if (!r.gps && loc && (loc.source === 'exif' || loc.source === 'xmp')) {
    core.sql.q('DELETE FROM photo_location WHERE photo_id = ?').run(photoId)
    core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?').run(photoId)
    core.sql.q('UPDATE photos SET has_gps = 0 WHERE id = ?').run(photoId)
  }
  core.sql
    .q(`INSERT INTO metadata_raw(photo_id, format, data) VALUES (?, 'json+deflate', ?) ON CONFLICT(photo_id) DO UPDATE SET data = excluded.data`)
    .run(photoId, deflateSync(Buffer.from(JSON.stringify(r.raw))))
  core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)').run(photoId)
  return first
}

/** Configured label names (`metadata.labelNames`, RATE-02), then Lightroom/Bridge names and digiKam numeric color labels → our label set. */
export function mapLabel(v: string): ColorLabel | null {
  const s = v.trim().toLowerCase()
  const names = setting('metadata.labelNames')
  for (const [label, name] of Object.entries(names) as [ColorLabel, string][]) if (name.trim().toLowerCase() === s) return label
  const byName: Record<string, ColorLabel> = {
    red: 'red',
    rot: 'red',
    rouge: 'red',
    '1': 'red',
    yellow: 'yellow',
    gelb: 'yellow',
    jaune: 'yellow',
    '3': 'yellow',
    green: 'green',
    grün: 'green',
    vert: 'green',
    '4': 'green',
    blue: 'blue',
    blau: 'blue',
    bleu: 'blue',
    '5': 'blue',
    purple: 'purple',
    lila: 'purple',
    violet: 'purple',
    magenta: 'purple',
    '6': 'purple'
  }
  return byName[s] ?? null
}

registerTask({
  name: 'metadata',
  version: METADATA_VERSION,
  get label() {
    return t('core.jobs.readingMetadata')
  },
  resource: 'exif',
  priority: 10,
  batch: 24,
  enabled: () => true,
  async run(ids) {
    const locs = locateMany(ids).filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present')
    const errors = new Map<number, string | null>()
    const offline = new Set(ids)
    for (const l of locs) offline.delete(l.photoId)
    for (const id of offline) errors.set(id, 'offline')
    if (!locs.length) return errors
    const res = await core.media.call<(MetadataRecord | { error: string })[]>('metadata', {
      items: locs.map((l) => ({ path: l.path, sidecar: l.sidecar }))
    })
    const written: { photoId: number; record: MetadataRecord; first: boolean }[] = []
    core.sql.tx(() => {
      res.forEach((r, i) => {
        const id = locs[i].photoId
        if ('error' in r) errors.set(id, r.error)
        else written.push({ photoId: id, record: r, first: writeMetadata(id, r) })
      })
    })
    for (const w of written) await core.hooks.emit('metadata.written', w)
    await flushAdoptions()
    notifyChanged(written.map((w) => w.photoId))
    return errors
  }
})

const ANALYSIS_TASKS = ['faces', 'embed']

registerTask({
  name: 'thumb',
  version: THUMB_VERSION,
  get label() {
    return t('core.jobs.generatingThumbnails')
  },
  resource: 'cpu',
  priority: 5,
  batch: 3,
  enabled: () => true,
  run: (ids) => renderBatch(ids)
})

/** Thumbnail tiers + shared analysis image + decoder facts for a batch of photos. */
async function renderBatch(ids: number[]): Promise<Map<number, string | null>> {
  const errors = new Map<number, string | null>()
  const locs = locateMany(ids)
  const found = new Set(locs.map((l) => l.photoId))
  for (const id of ids) if (!found.has(id)) errors.set(id, 'not found')
  const wantAnalysisQ = core.sql.q(
    `SELECT 1 FROM processing_state WHERE photo_id = ? AND status = 'pending' AND task IN (${qs(ANALYSIS_TASKS.length)}) LIMIT 1`
  )
  await Promise.all(
    locs.map(async (l) => {
      if (l.rootStatus !== 'online' || l.fileStatus !== 'present') {
        errors.set(l.photoId, 'offline')
        return
      }
      try {
        const wantAnalysis = wantsAnalysis() && !!wantAnalysisQ.get(l.photoId, ...ANALYSIS_TASKS)
        const r = await core.media.call<RenderResult>('render', {
          input: decodeInput(l),
          tiers: [THUMB_TIERS.SMALL, THUMB_TIERS.MEDIUM],
          wantAnalysis
        })
        if (r.analysis) putAnalysis(l.photoId, r.analysis)
        else dropAnalysis(l.photoId)
        storeRender(l.photoId, r)
      } catch (err) {
        // Reported as this photo's task error (the scheduler records it in processing_state).
        errors.set(l.photoId, err instanceof Error ? err.message : String(err))
      }
    })
  )
  notifyChanged(locs.map((l) => l.photoId))
  return errors
}

/** Formats whose pre-ck-imageio thumbnails came from embedded previews / sips / QuickLook (or lack frame counts). */
const UPGRADE_SCOPE = `p.decoder IS NULL AND p.thumb_rev = 2 AND (p.media_type IN ('raw','video')
  OR p.format NOT IN ('jpg','jpeg','jpe','png','tif','tiff'))`

/**
 * One-time upgrade for libraries rendered before the ck-imageio helper: re-render RAW (full sensor decode), HEIC & co,
 * and videos (AVFoundation poster + codec/playability). New photos get the same through the thumb task.
 */
registerTask({
  name: 'mediainfo',
  version: '1',
  get label() {
    return t('core.jobs.upgradingPreviews')
  },
  resource: 'cpu',
  priority: 7,
  batch: 3,
  background: true,
  scopeSql: UPGRADE_SCOPE,
  after: ['thumb'],
  enabled: () => true,
  run(ids) {
    // The thumb task may have rendered these since they were queued.
    const still = ids.filter((id) => !!core.sql.q(`SELECT 1 FROM photos p WHERE p.id = ? AND ${UPGRADE_SCOPE}`).get(id))
    return still.length ? renderBatch(still) : Promise.resolve(new Map())
  }
})

/**
 * thumb_rev ≥ 3 = rendered with decoder provenance. Every re-render moves it on (a new value busts renderer caches,
 * e.g. after Photo › Rotate); 0–2 are older/unrendered states.
 */
const RENDERED_REV = 3
const MEASURED: Record<string, true> = { raw: true, imageio: true, video: true }

export function storeRender(photoId: number, r: RenderResult): void {
  const now = Date.now()
  const ins = core.thumbs.q(
    `INSERT INTO thumbnails(photo_id, tier, version, mime, width, height, data, last_access) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(photo_id, tier) DO UPDATE SET version = excluded.version, mime = excluded.mime, width = excluded.width,
       height = excluded.height, data = excluded.data, last_access = excluded.last_access`
  )
  core.thumbs.tx(() => {
    for (const tier of r.tiers) ins.run(photoId, tier.tier, Number(THUMB_VERSION), tier.mime, tier.w, tier.h, Buffer.from(tier.data), now)
  })
  const i = r.info
  const measured = MEASURED[i.decoder] && !!i.width && !!i.height ? 1 : 0
  const v = i.video
  core.sql
    .q(
      `UPDATE photos SET dominant_rgb = ?, thumbhash = ?, phash = ?, blur_score = ?, exposure_under = ?, exposure_over = ?,
        thumb_rev = CASE WHEN thumb_rev >= ${RENDERED_REV} THEN thumb_rev + 1 ELSE ${RENDERED_REV} END,
        width = CASE WHEN ? THEN ? ELSE coalesce(width, ?, ?) END,
        height = CASE WHEN ? THEN ? ELSE coalesce(height, ?, ?) END,
        duration_ms = coalesce(?, duration_ms),
        decoder = ?, frame_count = ?, is_hdr = ?, video_codec = ?, audio_codec = ?, fps = ?, has_audio = ?, playable = ?
       WHERE id = ?`
    )
    .run(
      r.dominant,
      Buffer.from(r.thumbhash),
      BigInt(r.phash),
      r.blur,
      r.exposure.under,
      r.exposure.over,
      measured,
      i.width,
      i.width,
      r.w,
      measured,
      i.height,
      i.height,
      r.h,
      v?.durationMs ?? null,
      i.decoder,
      i.frameCount,
      i.hdr ? 1 : 0,
      v?.codec ?? null,
      v?.audioCodec ?? null,
      v?.fps ?? null,
      v ? (v.hasAudio ? 1 : 0) : null,
      v?.playable ?? null,
      photoId
    )
}

/** Photos rendered before exposure was measured (AI-03); new renders store it in storeRender. */
const EXPOSURE_SCOPE = `p.exposure_under IS NULL AND p.thumb_rev >= 2`

registerTask({
  name: 'exposure',
  version: '1',
  get label() {
    return t('core.jobs.measuringExposure')
  },
  resource: 'cpu',
  priority: 8,
  batch: 16,
  background: true,
  scopeSql: EXPOSURE_SCOPE,
  after: ['thumb'],
  enabled: () => true,
  async run(ids) {
    const still = ids.filter((id) => !!core.sql.q(`SELECT 1 FROM photos p WHERE p.id = ? AND ${EXPOSURE_SCOPE}`).get(id))
    const thumbQ = core.thumbs.q<{ data: Buffer }>('SELECT data FROM thumbnails WHERE photo_id = ? ORDER BY tier DESC LIMIT 1')
    const upd = core.sql.q('UPDATE photos SET exposure_under = ?, exposure_over = ? WHERE id = ?')
    const errors = new Map<number, string | null>()
    const rerender: number[] = []
    for (const id of still) {
      const thumb = thumbQ.get(id)
      if (!thumb) {
        rerender.push(id)
        continue
      }
      try {
        // The stored medium thumbnail keeps the histogram's clipped ends; no need to decode the original again.
        const e = await core.media.call<Exposure>('exposureOfThumb', { data: new Uint8Array(thumb.data) })
        upd.run(e.under, e.over, id)
      } catch (err) {
        errors.set(id, err instanceof Error ? err.message : String(err))
      }
    }
    if (rerender.length) for (const [id, e] of await renderBatch(rerender)) errors.set(id, e)
    return errors
  }
})

/** Render a specific photo right now (thumbnail cache miss on a visible tile). */
const urgent = new Map<number, Promise<void>>()
export function renderNow(photoId: number): Promise<void> {
  let p = urgent.get(photoId)
  if (p) return p
  p = (async () => {
    const [l] = locateMany([photoId])
    if (!l || l.rootStatus !== 'online' || l.fileStatus !== 'present') throw new Error('offline')
    const r = await core.media.call<RenderResult>('render', { input: decodeInput(l), tiers: [THUMB_TIERS.SMALL, THUMB_TIERS.MEDIUM] })
    storeRender(photoId, r)
    core.sql.q(`UPDATE processing_state SET status = 'done', updated_at = ? WHERE task = 'thumb' AND photo_id = ?`).run(Date.now(), photoId)
    settled('thumb', [photoId])
    notifyChanged([photoId])
  })().finally(() => urgent.delete(photoId))
  urgent.set(photoId, p)
  return p
}

log.debug('media tasks registered')
