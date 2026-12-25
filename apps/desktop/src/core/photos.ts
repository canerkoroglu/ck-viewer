import { join } from 'node:path'
import { core } from './ctx'
import type { DecodeInput, RgbImage } from '../media/decode'
import type { MediaType } from '@shared/types'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { chunks, qs } from './util'

export interface PhotoLocator {
  photoId: number
  fileId: number
  path: string
  name: string
  ext: string
  mt: MediaType
  orientation: number | null
  /** User rotation (clockwise degrees, catalog-only) on top of `orientation`. */
  rotation: number
  rootId: number
  rootStatus: string
  fileStatus: string
  sidecar: string | null
  quickHash: Buffer | null
  size: number
}

interface LocatorRow {
  photo_id: number
  file_id: number
  root_path: string
  rel_path: string
  name: string
  ext: string
  media_type: MediaType
  orientation: number | null
  rotation: number
  root_id: number
  root_status: string
  file_status: string
  quick_hash: Buffer | null
  size: number
  folder_id: number
}

const LOCATOR_SQL = `
  SELECT p.id AS photo_id, f.id AS file_id, r.current_path AS root_path, d.rel_path, f.name, f.ext, p.media_type,
         p.orientation, p.rotation, r.id AS root_id, r.status AS root_status, f.status AS file_status, f.quick_hash, f.size, d.id AS folder_id
  FROM photos p
  JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
  JOIN folders d ON d.id = f.folder_id
  JOIN roots r ON r.id = d.root_id`

export const absPath = (rootPath: string, relPath: string, name: string) => (relPath ? join(rootPath, relPath, name) : join(rootPath, name))

function toLocator(r: LocatorRow): PhotoLocator {
  const sidecar = core.sql.val<string>(`SELECT name FROM files WHERE photo_id = ? AND role = 'sidecar_xmp' AND status = 'present' LIMIT 1`, r.photo_id)
  return {
    photoId: r.photo_id,
    fileId: r.file_id,
    path: absPath(r.root_path, r.rel_path, r.name),
    name: r.name,
    ext: r.ext,
    mt: r.media_type,
    orientation: r.orientation,
    rotation: r.rotation,
    rootId: r.root_id,
    rootStatus: r.root_status,
    fileStatus: r.file_status,
    sidecar: sidecar !== undefined ? absPath(r.root_path, r.rel_path, sidecar) : null,
    quickHash: r.quick_hash,
    size: r.size
  }
}

export function locate(photoId: number): PhotoLocator | null {
  const r = core.sql.get<LocatorRow>(`${LOCATOR_SQL} WHERE p.id = ?`, photoId)
  return r ? toLocator(r) : null
}

export function locateMany(ids: number[]): PhotoLocator[] {
  if (!ids.length) return []
  const out: PhotoLocator[] = []
  for (const chunk of chunks(ids)) {
    const rows = core.sql.db.prepare<unknown[], LocatorRow>(`${LOCATOR_SQL} WHERE p.id IN (${qs(chunk.length)})`).all(...chunk)
    for (const r of rows) out.push(toLocator(r))
  }
  return out
}

/** Locator that must be readable now (root online, file present). */
export function locateOnline(photoId: number): PhotoLocator {
  const l = locate(photoId)
  if (!l) throw new RpcError('NOT_FOUND', t('core.photo.idNotFound', { id: photoId }))
  if (l.rootStatus !== 'online') throw new RpcError('OFFLINE_ROOT', t('core.library.rootOffline'))
  if (l.fileStatus !== 'present') throw new RpcError('NOT_FOUND', t('core.library.fileMissing'))
  return l
}

export const decodeInput = (l: PhotoLocator): DecodeInput => ({ path: l.path, ext: l.ext, mt: l.mt, orientation: l.orientation, rotation: l.rotation })

// ---------------------------------------------------------------------------------------------
// Shared analysis-image cache: thumbnails, faces and embeddings decode a photo once (SYSTEM_ARCHITECTURE §4.1).

const MAX_ANALYSIS = 24
const analysisCache = new Map<number, RgbImage>()
const analysisInflight = new Map<number, Promise<RgbImage>>()
/** Images the thumbnail task left here that nobody has used yet. */
const unused = new Set<number>()

function remember(photoId: number, img: RgbImage): void {
  analysisCache.delete(photoId)
  analysisCache.set(photoId, img)
  while (analysisCache.size > MAX_ANALYSIS) {
    const ids = [...analysisCache.keys()]
    // The oldest image that has served its purpose; failing that, the oldest.
    const out = ids.find((id) => id !== photoId && !unused.has(id)) ?? ids[0]
    analysisCache.delete(out)
    unused.delete(out)
  }
}

/**
 * Whether the thumbnail task should hand over its decoded image for the AI tasks. While they are behind, the cache is
 * full of images they have yet to use, and each further one would only push such an image out.
 */
export const wantsAnalysis = (): boolean => unused.size < MAX_ANALYSIS

/** Keep the image a thumbnail was rendered from for the AI tasks (see `analysisAtHand`). */
export function putAnalysis(photoId: number, img: RgbImage): void {
  unused.add(photoId)
  remember(photoId, img)
}

/** The photo was rendered again (e.g. rotated): an image from before must not be used. */
export function dropAnalysis(photoId: number): void {
  analysisCache.delete(photoId)
  unused.delete(photoId)
}

/** Photos whose analysis image is in memory, newest first: the AI tasks start with these and save a decode. */
export const analysisAtHand = (): number[] => [...analysisCache.keys()].reverse()

/** Oriented sRGB RGB image ≤1280 px for analysis (faces, embeddings). Deduplicated and LRU-cached. */
export async function getAnalysis(photoId: number): Promise<RgbImage> {
  const hit = analysisCache.get(photoId)
  unused.delete(photoId)
  if (hit) return hit
  let p = analysisInflight.get(photoId)
  if (!p) {
    const l = locateOnline(photoId)
    p = core.media.call<RgbImage>('analysis', { input: decodeInput(l), maxEdge: 1280 }).finally(() => analysisInflight.delete(photoId))
    analysisInflight.set(photoId, p)
  }
  const img = await p
  remember(photoId, img)
  return img
}

/** Start decoding the photo that is up next while the current one is processed. */
export function prefetchAnalysis(photoId: number | undefined): void {
  // A failure is reported when the photo's own turn comes.
  if (photoId !== undefined) void getAnalysis(photoId).catch(() => undefined)
}
