import { inflateSync } from 'node:zlib'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { BROWSER_NATIVE } from '@shared/formats'
import type { HandlerModule } from '@shared/contract'
import type { MetadataGroupDTO } from '@shared/contract/photo'
import type { ColorLabel, FaceDTO, Flag, PhotoDetailDTO, PhotoFileDTO, PhotoTagDTO } from '@shared/types'
import { core } from '../ctx'
import { locate } from '../photos'
import { proxyStatus } from '../assets/proxy'
import { recordView, resolveSelection } from '../query'
import { setColumn } from '../mutate'
import { init as initRotation, rotatePhotos } from '../rotation'
import { captureUndo, pushUndoGroup, undo, redo, type UndoEntry } from '../undo'
import { countryNameOf } from '../util'

interface DetailRow {
  id: number
  uuid: string
  media_type: PhotoDetailDTO['mt']
  format: string
  width: number | null
  height: number | null
  orientation: number | null
  rotation: number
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
  creator: string | null
  copyright: string | null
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
  serial: string | null
  metering: string | null
  white_balance: string | null
  bit_depth: number | null
  headline: string | null
  iptc_city: string | null
  iptc_state: string | null
  iptc_country: string | null
}

interface LocationRow {
  lat: number
  lon: number
  alt: number | null
  source: string
  country_cc: string | null
  admin1: string | null
  city: string | null
  admin2: string | null
  landmark: string | null
}

/** Chromium's practical decode limit (media/decode.ts MAX_FULL_EDGE). */
const MAX_FULL_EDGE = 16384

/** Which URL holds 100 % pixels (PhotoDetailDTO.fullRes). */
function fullResOf(p: DetailRow): PhotoDetailDTO['fullRes'] {
  if (p.media_type === 'video') return 'preview'
  const edge = Math.max(p.width ?? 0, p.height ?? 0)
  // A user-rotated photo is shown from rendered pixels (the original would come out unrotated).
  if (BROWSER_NATIVE[p.format] && edge <= MAX_FULL_EDGE && !p.rotation) return 'original'
  // RAW whose camera the RAW engine doesn't know (or no helper): only the embedded camera preview exists.
  if (p.decoder === 'embedded' || p.decoder === 'exiftool') return 'preview'
  return 'full'
}

const plural = (count: number) => t('common.photos', { count })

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
    if (!p) throw new RpcError('NOT_FOUND', t('core.photo.notFound'))
    const l = locate(id)
    const fileRow = l ? core.sql.get<FileStatRow>('SELECT size, mtime_ms, status FROM files WHERE id = ?', l.fileId) : null
    const m = core.sql.get<MetadataRow>('SELECT * FROM photo_metadata WHERE photo_id = ?', id)
    const loc = core.sql.get<LocationRow>('SELECT * FROM photo_location WHERE photo_id = ?', id)
    const tags = core.sql.all<PhotoTagDTO>(
      `SELECT t.id, t.path, t.name, pt.status, pt.source, pt.confidence, pt.model_id AS modelId, pt.model_version AS modelVersion,
         pt.created_at AS createdAt FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.photo_id = ? AND pt.status <> 'rejected' ORDER BY pt.status, t.path`,
      id
    )
    const albums = core.sql.all<{ id: number; name: string }>(
      'SELECT a.id, a.name FROM album_photos ap JOIN albums a ON a.id = ap.album_id WHERE ap.photo_id = ? ORDER BY a.name',
      id
    )
    const eventTitle = p.event_id ? core.sql.val<string | null>('SELECT title FROM events WHERE id = ?', p.event_id) : undefined
    const countryName = loc?.country_cc ? countryNameOf(loc.country_cc) : null
    const conflicted = !!core.sql.val('SELECT 1 FROM xmp_conflicts WHERE photo_id = ? LIMIT 1', id)
    const xmpState: PhotoDetailDTO['xmpState'] = conflicted ? 'conflict' : p.xmp_synced_rev < p.user_rev ? 'pending' : l?.sidecar ? 'synced' : 'none'
    const big = (p.width ?? 0) * (p.height ?? 0) > 60_000_000
    return {
      id: p.id,
      uuid: p.uuid,
      mt: p.media_type,
      fmt: p.format,
      w: p.width,
      h: p.height,
      orientation: p.orientation,
      rotation: p.rotation,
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
      creator: p.creator,
      copyright: p.copyright,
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
            copyright: m.copyright,
            serial: m.serial,
            metering: m.metering,
            whiteBalance: m.white_balance,
            bitDepth: m.bit_depth,
            headline: m.headline,
            iptcCity: m.iptc_city,
            iptcState: m.iptc_state,
            iptcCountry: m.iptc_country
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
            city: loc.city,
            admin2: loc.admin2,
            landmark: loc.landmark
          }
        : null,
      tags,
      faces: faceDtos(id),
      albums,
      eventId: p.event_id,
      eventTitle: eventTitle ?? null,
      dupGroupId: p.dup_group_id,
      xmpState,
      nativeViewable: !!BROWSER_NATIVE[p.format] && !big && !p.rotation,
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

  async 'photo.metadataRaw'({ id }) {
    const l = locate(id)
    if (l && l.rootStatus === 'online' && l.fileStatus === 'present') {
      const groups = await core.media.call<MetadataGroupDTO[]>('metadataGroups', { path: l.path, sidecar: l.sidecar })
      return { groups, live: true }
    }
    // Offline: the flattened copy stored by the last metadata read (no group names).
    const data = core.sql.val<Buffer>('SELECT data FROM metadata_raw WHERE photo_id = ?', id)
    if (!data) return { groups: [], live: false }
    const tags = JSON.parse(inflateSync(data).toString('utf8')) as Record<string, unknown> // ExifTool's JSON object, stored by writeMetadata
    return { groups: [{ group: t('core.photo.catalogCopy'), tags }], live: false }
  },

  async 'photo.setRating'({ sel, rating }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'rating', rating, t('core.photo.rateUndo', { photos: plural(ids.length), rating }))
    return { count: n, undoable: true, label: t('core.photo.rated', { photos: plural(n), stars: '★'.repeat(rating) || '0★' }) }
  },
  async 'photo.setLabel'({ sel, label }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'color_label', label, t('core.photo.labelUndo', { photos: plural(ids.length) }))
    return {
      count: n,
      undoable: true,
      label: label
        ? t('core.photo.labeled', { photos: plural(n), label: t(`core.photo.colors.${label}`) })
        : t('core.photo.clearedLabel', { photos: plural(n) })
    }
  },
  async 'photo.setFlag'({ sel, flag }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'flag', flag, t('core.photo.flagUndo', { photos: plural(ids.length) }))
    return {
      count: n,
      undoable: true,
      label: t(flag ? (flag === 'pick' ? 'core.photo.picked' : 'core.photo.rejected') : 'core.photo.unflagged', { photos: plural(n) })
    }
  },
  async 'photo.setFavorite'({ sel, favorite }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'favorite', favorite ? 1 : 0, t('core.photo.favoriteUndo', { photos: plural(ids.length) }))
    return { count: n, undoable: true, label: t(favorite ? 'core.photo.addedToFavorites' : 'core.photo.removedFromFavorites', { photos: plural(n) }) }
  },
  async 'photo.toggleFavorite'({ sel }) {
    const ids = resolveSelection(sel)
    const anyOff =
      ids.length > 0 && !!core.sql.val('SELECT 1 FROM photos WHERE favorite = 0 AND id IN (SELECT value FROM json_each(?)) LIMIT 1', JSON.stringify(ids))
    const n = await setColumn(ids, 'favorite', anyOff ? 1 : 0, t('core.photo.toggleFavoriteUndo'))
    return { count: n, undoable: true, label: t(anyOff ? 'core.photo.addedToFavorites' : 'core.photo.removedFromFavorites', { photos: plural(n) }) }
  },
  async 'photo.setHidden'({ sel, hidden }) {
    const ids = resolveSelection(sel)
    const n = await setColumn(ids, 'hidden', hidden ? 1 : 0, t(hidden ? 'core.photo.hideUndo' : 'core.photo.unhideUndo'))
    return { count: n, undoable: true, label: t(hidden ? 'core.photo.hid' : 'core.photo.unhid', { photos: plural(n) }) }
  },
  async 'photo.rotate'({ sel, by, reset }) {
    const ids = resolveSelection(sel)
    const n = await rotatePhotos(ids, reset ? { to: 0 } : { by: by ?? 90 }, t('core.photo.rotateUndo', { photos: plural(ids.length) }))
    const done = reset ? 'core.photo.rotationReset' : by === 180 ? 'core.photo.rotated180' : by === -90 ? 'core.photo.rotatedLeft' : 'core.photo.rotatedRight'
    // A turn always changes a still, so nothing turned means the selection held only videos.
    return { count: n, undoable: n > 0, label: n || reset ? t(done, { photos: plural(n) }) : t('core.photo.rotateNone') }
  },
  async 'photo.setText'({ sel, title, caption, creator, copyright }) {
    const ids = resolveSelection(sel)
    const fields = [
      ['title', title],
      ['caption', caption],
      ['creator', creator],
      ['copyright', copyright]
    ] as const
    const changed: string[] = []
    const parts: UndoEntry[] = []
    for (const [column, value] of fields) {
      if (value === undefined) continue
      // setColumn pushes its undo entry synchronously; the fields become one entry (one Undo reverts the whole edit).
      const field = t(`core.photo.fields.${column}`)
      const [done, entries] = captureUndo(() =>
        setColumn(ids, column, value?.trim() || null, t('core.photo.editFieldUndo', { field, photos: plural(ids.length) }))
      )
      parts.push(...entries)
      await done
      changed.push(field)
    }
    const label = t('core.photo.updatedFields', {
      fields: changed.join(t('core.photo.fieldSeparator')) || t('core.photo.noFields'),
      photos: plural(ids.length)
    })
    pushUndoGroup(label, parts)
    return { count: ids.length, undoable: true, label }
  },
  'photo.markViewed'({ id }) {
    recordView(id)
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

export function init(): void {
  initRotation()
}
