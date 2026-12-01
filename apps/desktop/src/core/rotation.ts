import { rm } from 'node:fs/promises'
import { composeOrientation, normRotation, rotateBox, rotatePoints, rotationBetween, swapsAxes, type Rotation } from '@shared/rotation'
import { core } from './ctx'
import { enqueue } from './scheduler'
import { pushUndo } from './undo'
import { afterUserChange } from './mutate'
import { chunks, qs } from './util'
import { kpsFromBlob, kpsToBlob } from './faces/state'
import { parseAltBox } from './faces/geom'
import { registerXmpContributor } from './xmp/sync'
import { announce } from './faces/notify'
import { OCR_TASK } from './vision'
import { log } from '../node/log'

/**
 * Photo › Rotate (catalog-only). `photos.rotation` is a clockwise quarter turn on top of the file's EXIF orientation;
 * the original is never modified. Everything derived from the pixels follows the turn:
 * - Media decodes apply it (thumbnails, previews, full renders, faces, embeddings, exports — see media/decode.ts);
 * - stored thumbnails/previews/face crops are dropped and re-rendered (thumb_rev moves on, busting renderer caches);
 * - face boxes and landmarks are turned with the picture (names and recognition stay), width/height swap;
 * - the XMP sidecar gets tiff:Orientation = file orientation ∘ turn, so Lightroom/darktable/Bridge agree.
 * A sidecar tiff:Orientation that differs from the file (e.g. a rotation made in Lightroom) is adopted as the turn
 * while the photo has never been rotated in CK (`rotated_at` NULL); after that the catalog wins.
 */

interface RotRow {
  id: number
  rotation: number
  media_type: string
}

interface FaceRow {
  id: number
  x: number
  y: number
  w: number
  h: number
  landmarks: Buffer | null
  alt_box: string | null
}

/** Stills only: a video's own rotation metadata decides how it plays. */
const ROTATABLE = `media_type <> 'video'`

function rowsOf(ids: number[]): RotRow[] {
  const out: RotRow[] = []
  for (const chunk of chunks(ids)) {
    out.push(...core.sql.db.prepare<unknown[], RotRow>(`SELECT id, rotation, media_type FROM photos WHERE id IN (${qs(chunk.length)})`).all(...chunk))
  }
  return out
}

/** Turn the stored face geometry of one photo by `delta` (display space before → after). */
function turnFaces(photoId: number, delta: Rotation, now: number): number[] {
  const faces = core.sql.all<FaceRow>('SELECT id, x, y, w, h, landmarks, alt_box FROM faces WHERE photo_id = ?', photoId)
  const upd = core.sql.q('UPDATE faces SET x = ?, y = ?, w = ?, h = ?, landmarks = ?, alt_box = ?, updated_at = ? WHERE id = ?')
  for (const f of faces) {
    const b = rotateBox(delta, f)
    const kps = kpsFromBlob(f.landmarks)
    const alt = parseAltBox(f.alt_box)
    const altTurned = alt ? rotateBox(delta, alt) : null
    upd.run(
      b.x,
      b.y,
      b.w,
      b.h,
      kps ? kpsToBlob(rotatePoints(delta, kps)) : f.landmarks,
      altTurned ? JSON.stringify([altTurned.x, altTurned.y, altTurned.w, altTurned.h]) : null,
      now,
      f.id
    )
  }
  return faces.map((f) => f.id)
}

/**
 * Store new turns (catalog writes only, one transaction); returns the photos that changed and their face ids.
 * `userEdit` bumps user_rev (XMP sync); adoption from a sidecar does not (the sidecar already says so).
 */
function store(next: Map<number, Rotation>, userEdit: boolean): { changed: number[]; faceIds: number[] } {
  const now = Date.now()
  const changed: number[] = []
  const faceIds: number[] = []
  const upd = core.sql.q(
    // thumb_rev moves on now so every view drops its cached pixels at once (renders fill in on demand).
    `UPDATE photos SET rotation = ?, rotated_at = ?, user_rev = user_rev + ?, updated_at = ?,
       thumb_rev = CASE WHEN thumb_rev >= 3 THEN thumb_rev + 1 ELSE thumb_rev END,
       width = CASE WHEN ? THEN height ELSE width END, height = CASE WHEN ? THEN width ELSE height END
     WHERE id = ?`
  )
  core.sql.tx(() => {
    for (const r of rowsOf([...next.keys()])) {
      if (r.media_type === 'video') continue
      const to = next.get(r.id) ?? 0
      const delta = normRotation(to - r.rotation)
      if (!delta) continue
      const swap = swapsAxes(delta) ? 1 : 0
      upd.run(to, now, userEdit ? 1 : 0, now, swap, swap, r.id)
      faceIds.push(...turnFaces(r.id, delta, now))
      changed.push(r.id)
    }
  })
  return { changed, faceIds }
}

/** Drop pixels rendered at the old turn and queue the re-render (thumbnails, embeddings, OCR). */
async function rerender(ids: number[], faceIds: number[]): Promise<void> {
  if (!ids.length) return
  const previews: string[] = []
  core.thumbs.tx(() => {
    for (const chunk of chunks(ids)) {
      previews.push(
        ...core.thumbs.db
          .prepare<unknown[], { path: string }>(`SELECT path FROM previews WHERE photo_id IN (${qs(chunk.length)})`)
          .all(...chunk)
          .map((p) => p.path)
      )
      core.thumbs.db.prepare(`DELETE FROM previews WHERE photo_id IN (${qs(chunk.length)})`).run(...chunk)
      // Tier 0 (the scanner's embedded EXIF thumbnail) goes too: it would show the old turn until the re-render.
      core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(chunk.length)})`).run(...chunk)
    }
    for (const chunk of chunks(faceIds)) core.thumbs.db.prepare(`DELETE FROM face_crops WHERE face_id IN (${qs(chunk.length)})`).run(...chunk)
  })
  for (const p of previews) await rm(p, { force: true }).catch((err: unknown) => log.warn('stale preview not removed', { err: String(err) }))
  enqueue('thumb', ids, true)
  enqueue('embed', ids, true)
  enqueue(OCR_TASK, ids, true)
}

async function apply(next: Map<number, Rotation>, userEdit: boolean): Promise<number[]> {
  const { changed, faceIds } = store(next, userEdit)
  await rerender(changed, faceIds)
  // People views show face crops and boxes: refresh them.
  if (faceIds.length) announce(changed, true)
  return changed
}

/**
 * Turn the photos by `by` degrees clockwise (±90 or 180), or set an absolute turn with `to`; videos are skipped.
 * One undo entry. Returns the number of photos turned.
 */
export async function rotatePhotos(ids: number[], change: { by: number } | { to: number }, label: string): Promise<number> {
  const rows = rowsOf(ids).filter((r) => r.media_type !== 'video')
  const prev = new Map<number, Rotation>(rows.map((r) => [r.id, normRotation(r.rotation)]))
  const next = new Map<number, Rotation>(rows.map((r) => [r.id, 'by' in change ? normRotation(r.rotation + change.by) : normRotation(change.to)]))
  const changed = await apply(next, true)
  if (!changed.length) return 0
  const keep = (m: Map<number, Rotation>) => new Map(changed.map((id) => [id, m.get(id) ?? 0] as [number, Rotation]))
  const before = keep(prev)
  const after = keep(next)
  pushUndo({
    label,
    undo: async () => afterUserChange(await apply(before, true)),
    redo: async () => afterUserChange(await apply(after, true))
  })
  await afterUserChange(changed)
  return changed.length
}

const pendingAdoptions = new Map<number, Rotation>()

/**
 * Metadata read: a sidecar tiff:Orientation that turns the file's own orientation is adopted as the photo's turn while
 * it was never rotated in CK (applied by `flushAdoptions` after the metadata batch). Mirrored variants are ignored.
 */
export function noteSidecarOrientation(photoId: number, fileOrientation: number | null, xmpOrientation: number | null): void {
  if (xmpOrientation === null) return
  const p = core.sql.get<{ rotation: number; rotated_at: number | null }>(`SELECT rotation, rotated_at FROM photos WHERE id = ? AND ${ROTATABLE}`, photoId)
  if (!p || p.rotated_at !== null) return
  const turn = rotationBetween(fileOrientation, xmpOrientation)
  if (turn !== null && turn !== normRotation(p.rotation)) pendingAdoptions.set(photoId, turn)
}

/** Apply sidecar rotations noted during the last metadata batch (outside its transaction). */
export async function flushAdoptions(): Promise<void> {
  if (!pendingAdoptions.size) return
  const next = new Map(pendingAdoptions)
  pendingAdoptions.clear()
  const changed = await apply(next, false)
  if (changed.length) {
    log.info('rotation adopted from XMP sidecars', { photos: changed.length })
    await afterUserChange(changed, false)
  }
}

/** Sidecar tags for a photo's turn: only for photos rotated in CK (or adopted), so other apps' sidecars are left alone. */
export function xmpOrientationTags(photoId: number): { Orientation: number } | null {
  const p = core.sql.get<{ orientation: number | null; rotation: number; rotated_at: number | null }>(
    'SELECT orientation, rotation, rotated_at FROM photos WHERE id = ?',
    photoId
  )
  if (!p || p.rotated_at === null) return null
  return { Orientation: composeOrientation(p.orientation, p.rotation) }
}

export function init(): void {
  registerXmpContributor(xmpOrientationTags)
}
