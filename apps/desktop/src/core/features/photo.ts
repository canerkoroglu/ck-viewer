import { inflateSync } from 'node:zlib'
import { RpcError } from '@shared/rpc'
import { BROWSER_NATIVE } from '@shared/formats'
import type { HandlerModule } from '@shared/contract'
import type { ColorLabel, FaceDTO, Flag, PhotoDetailDTO, PhotoFileDTO, PhotoTagDTO } from '@shared/types'
import { core } from '../ctx'
import { locate } from '../photos'
import { proxyStatus } from '../assets/proxy'
import { resolveSelection } from '../query'
import { setColumn } from '../mutate'
import { undo, redo } from '../undo'
import { countryNameOf } from '../util'

interface DetailRow {
  id: number
  uuid: string
  media_type: PhotoDetailDTO['mt']
  format: string
  width: number | null
  height: number | null
  orientation: number | null
  duration_ms: number | null
  taken_local: number | null
  taken_offset_min: number | null
  taken_source: string | null
  imported_at: number
  rating: number
  color_label: ColorLabel | null
  flag: Flag | null
  favorite: number
  hidden: number
  title: string | null
  caption: string | null
  blur_score: number | null
  face_count: number | null
  event_id: number | null
  dup_group_id: number | null
  user_rev: number
  xmp_synced_rev: number
  thumb_rev: number
  decoder: string | null
  frame_count: number | null
  is_hdr: number
  video_codec: string | null
  audio_codec: string | null
  fps: number | null
  has_audio: number | null
  playable: PhotoDetailDTO['playable']
  has_live: number
}

interface FaceDtoRow {
  id: number
  photo_id: number
  x: number
  y: number
  w: number
  h: number
  person_id: number | null
  person_name: string | null
  suggested_person_id: number | null
  sugg_name: string | null
  assignment: FaceDTO['assignment']
  match_score: number | null
  quality: number | null
  sharpness: number | null
  source: FaceDTO['source']
  cluster_id: number | null
}

interface FileStatRow {
  size: number
  mtime_ms: number
  status: PhotoFileDTO['status']
}

/** The `photo_metadata` columns the detail panel shows. */
interface MetadataRow {
  camera_make: string | null
  camera_model: string | null
  lens_model: string | null
  exposure_s: number | null
  f_number: number | null
  iso: number | null
  focal_mm: number | null
  focal_35mm: number | null
  flash: number | null
  exposure_bias: number | null
  software: string | null
  icc_desc: string | null
  color_space: string | null
  creator: string | null
  copyright: string | null
}

interface LocationRow {
  lat: number
  lon: number
  alt: number | null
  source: string
  country_cc: string | null
  admin1: string | null
  city: string | null
}

/** Chromium's practical decode limit (media/decode.ts MAX_FULL_EDGE). */
const MAX_FULL_EDGE = 16384

/** Which URL holds 100 % pixels (PhotoDetailDTO.fullRes). */
function fullResOf(p: DetailRow): PhotoDetailDTO['fullRes'] {
  if (p.media_type === 'video') return 'preview'
  const edge = Math.max(p.width ?? 0, p.height ?? 0)
  if (BROWSER_NATIVE[p.format] && edge <= MAX_FULL_EDGE) return 'original'
  // RAW whose camera the RAW engine doesn't know (or no helper): only the embedded camera preview exists.
  if (p.decoder === 'embedded' || p.decoder === 'exiftool') return 'preview'
  return 'full'
}

const plural = (n: number) => (n === 1 ? '1 photo' : `${n} photos`)

export function faceDtos(photoId: number): FaceDTO[] {
  const rows = core.sql.all<FaceDtoRow>(
    `SELECT f.*, pe.name AS person_name, sp.name AS sugg_name FROM faces f
     LEFT JOIN people pe ON pe.id = f.person_id LEFT JOIN people sp ON sp.id = f.suggested_person_id
     WHERE f.photo_id = ? AND f.assignment <> 'ignored' ORDER BY f.x`,
    photoId
  )
  return rows.map((f) => ({
    id: f.id,
    photoId: f.photo_id,
    x: f.x,
    y: f.y,
    w: f.w,
    h: f.h,
    personId: f.person_id,
    personName: f.person_name,
    suggestedPersonId: f.suggested_person_id,
    suggestedPersonName: f.sugg_name,
    assignment: f.assignment,
    score: f.match_score,
    quality: f.quality,
    sharpness: f.sharpness,
    source: f.source,
    clusterId: f.cluster_id
  }))
}

export const handlers: HandlerModule = {
  'photo.detail'({ id }) {
    const p = core.sql.get<DetailRow>('SELECT * FROM photos WHERE id = ?', id)
    if (!p) throw new RpcError('NOT_FOUND', 'photo not found')
    const l = locate(id)
    const fileRow = l ? core.sql.get<FileStatRow>('SELECT size, mtime_ms, status FROM files WHERE id = ?', l.fileId) : null
    const m = core.sql.get<MetadataRow>('SELECT * FROM photo_metadata WHERE photo_id = ?', id)
    const loc = core.sql.get<LocationRow>('SELECT * FROM photo_location WHERE photo_id = ?', id)
    const tags = core.sql.all<PhotoTagDTO>(
      `SELECT t.id, t.path, t.name, pt.status, pt.source, pt.confidence FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.photo_id = ? AND pt.status <> 'rejected' ORDER BY pt.status, t.path`,
      id
    )
    const albums = core.sql.all<{ id: number; name: string }>(
      'SELECT a.id, a.name FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? ORDER BY a.name',
      id
    )
    const eventTitle = p.event_id ? core.sql.val<string | null>('SELECT title FROM events WHERE id = ?', p.event_id) : undefined
    const countryName = loc?.country_cc ? countryNameOf(loc.country_cc) : null
    const xmpState: PhotoDetailDTO['xmpState'] = l?.sidecar
      ? p.xmp_synced_rev < p.user_rev
        ? 'pending'
        : 'synced'
      : p.xmp_synced_rev < p.user_rev
        ? 'pending'
        : 'none'
    const big = (p.width ?? 0) * (p.height ?? 0) > 60_000_000
    return {
      id: p.id,
      uuid: p.uuid,
      mt: p.media_type,
      fmt: p.format,
      w: p.width,
      h: p.height,
      orientation: p.orientation,
      durationMs: p.duration_ms,
      taken: p.taken_local,
      takenOffsetMin: p.taken_offset_min,
      takenSource: p.taken_source,
      importedAt: p.imported_at,
      rating: p.rating,
      label: p.color_label,
      flag: p.flag,
      fav: !!p.favorite,
      hidden: !!p.hidden,
      title: p.title,
      caption: p.caption,
      blur: p.blur_score,
      faceCount: p.face_count,
      file:
        l && fileRow
          ? { path: l.path, name: l.name, ext: l.ext, size: fileRow.size, mtime: fileRow.mtime_ms, status: fileRow.status, sidecar: l.sidecar }
          : null,
      exif: m
        ? {
            make: m.camera_make,
            model: m.camera_model,
            lens: m.lens_model,
            exposure: m.exposure_s,
            fNumber: m.f_number,
            iso: m.iso,
            focal: m.focal_mm,
            focal35: m.focal_35mm,
            flash: m.flash,
            bias: m.exposure_bias,
            software: m.software,
            colorSpace: m.icc_desc ?? m.color_space,
            creator: m.creator,
            copyright: m.copyright
          }
        : null,
      location: loc
        ? {
            lat: loc.lat,
            lon: loc.lon,
            alt: loc.alt,
            source: loc.source,
            country: countryName ?? loc.country_cc,
            countryCode: loc.country_cc,
            admin1: loc.admin1,
            city: loc.city
          }
        : null,
      tags,
      faces: faceDtos(id),
      albums,
      eventId: p.event_id,
      eventTitle: eventTitle ?? null,
      dupGroupId: p.dup_group_id,
      xmpState,
      nativeViewable: !!BROWSER_NATIVE[p.format] && !big,
      tv: p.thumb_rev,
      off: !l || l.rootStatus !== 'online' || l.fileStatus !== 'present',
      fullRes: fullResOf(p),
      fullCapped: fullResOf(p) === 'full' && Math.max(p.width ?? 0, p.height ?? 0) > MAX_FULL_EDGE,
      live: !!p.has_live,
      playable: p.media_type === 'video' ? p.playable : null,
      animated: (p.frame_count ?? 1) > 1,
      decoder: p.decoder,
      video:
        p.media_type === 'video'
          ? { codec: p.video_codec, audioCodec: p.audio_codec, fps: p.fps, hasAudio: p.has_audio === null ? null : !!p.has_audio, hdr: !!p.is_hdr }
          : null
    }
  },

  'photo.metadataRaw'({ id }) {
    const data = core.sql.val<Buffer>('SELECT data FROM metadata_raw WHERE photo_id = ?', id)
    if (!data) return {}
    return JSON.parse(inflateSync(data).toString('utf8')) as Record<string, unknown> // ExifTool's JSON object, stored by writeMetadata
  },

  async 'photo.setRating'({ sel, rating }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'rating', rating, `Rate ${plural(ids.length)} ${rating}★`)
    return { count: n, undoable: true, label: `Rated ${plural(n)} ${'★'.repeat(rating) || '0★'}` }
  },
  async 'photo.setLabel'({ sel, label }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'color_label', label, `Label ${plural(ids.length)}`)
    return { count: n, undoable: true, label: label ? `Labeled ${plural(n)} ${label}` : `Cleared label on ${plural(n)}` }
  },
  async 'photo.setFlag'({ sel, flag }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'flag', flag, `Flag ${plural(ids.length)}`)
    return { count: n, undoable: true, label: flag ? `${flag === 'pick' ? 'Picked' : 'Rejected'} ${plural(n)}` : `Unflagged ${plural(n)}` }
  },
  async 'photo.setFavorite'({ sel, favorite }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'favorite', favorite ? 1 : 0, `Favorite ${plural(ids.length)}`)
    return { count: n, undoable: true, label: favorite ? `Added ${plural(n)} to favorites` : `Removed ${plural(n)} from favorites` }
  },
  async 'photo.toggleFavorite'({ sel }) {
    const ids = resolveSelection(sel)
    const anyOff =
      ids.length > 0 && !!core.sql.val('SELECT 1 FROM photos WHERE favorite = 0 AND id IN (SELECT value FROM json_each(?)) LIMIT 1', JSON.stringify(ids))
    const n = await setColumn(ids, 'favorite', anyOff ? 1 : 0, 'Toggle favorite')
    return { count: n, undoable: true, label: anyOff ? `Added ${plural(n)} to favorites` : `Removed ${plural(n)} from favorites` }
  },
  async 'photo.setHidden'({ sel, hidden }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'hidden', hidden ? 1 : 0, hidden ? 'Hide' : 'Unhide')
    return { count: n, undoable: true, label: hidden ? `Hid ${plural(n)}` : `Unhid ${plural(n)}` }
  },
  async 'photo.setText'({ id, title, caption }) {
    if (title !== undefined) await setColumn([id], 'title', title?.trim() || null, 'Edit title')
    if (caption !== undefined) await setColumn([id], 'caption', caption?.trim() || null, 'Edit caption')
    return { count: 1, undoable: true, label: 'Updated description' }
  },
  'photo.markViewed'({ id }) {
    core.sql.q('UPDATE photos SET last_viewed_at = ? WHERE id = ?').run(Date.now(), id)
  },
  'photo.resolve': ({ sel, limit }) => resolveSelection(sel, limit),
  async 'edit.undo'() {
    return undo()
  },
  async 'edit.redo'() {
    return redo()
  },
  'photo.proxyStatus': ({ id, part, start }) => proxyStatus(id, part ?? 'media', start ?? false)
}
