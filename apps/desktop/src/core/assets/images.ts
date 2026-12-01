import { existsSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { BROWSER_NATIVE, BROWSER_VIDEO } from '@shared/formats'
import { core } from '../ctx'
import { THUMB_TIERS } from '../db'
import { decodeInput, locateOnline } from '../photos'
import { renderNow } from '../tasks/media-tasks'
import type { ThumbTier, ViewerJpeg } from '../../media/decode'
import { log } from '../../node/log'
import { contentTag, fullCache, touchThumbs } from './cache'

/** Image assets for ck:// (thumbnails, previews, originals, full-resolution renders, face and region crops). */

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm'
}

export interface AssetBytes {
  data: Uint8Array
  mime: string
}
export interface AssetFile {
  path: string
  mime: string
}

interface BlobRow {
  data: Buffer
  mime: string
}

interface PreviewRow {
  path: string
  version: number
}

interface FaceBoxRow {
  photo_id: number
  x: number
  y: number
  w: number
  h: number
}

/** 2: RAW previews come from the full sensor decode (ck-imageio) instead of the embedded camera JPEG. */
const previewVersion = 2

export async function thumb({ id, tier }: { id: number; tier: number }): Promise<AssetBytes> {
  const read = () => core.thumbs.get<BlobRow>('SELECT data, mime FROM thumbnails WHERE photo_id = ? AND tier = ?', id, tier)
  let row = read()
  if (row) {
    // Main serves most thumbnails itself (and reports them in batches); this is its fallback, so one guarded update is fine.
    touchThumbs([id, tier])
    return { data: row.data, mime: row.mime }
  }
  if (tier === THUMB_TIERS.SMALL || tier === THUMB_TIERS.MEDIUM) {
    await renderNow(id)
  } else {
    const l = locateOnline(id)
    const t = await core.media.call<ThumbTier>('tier', { input: decodeInput(l), tier })
    core.thumbs
      .q(
        `INSERT INTO thumbnails(photo_id, tier, version, mime, width, height, data, last_access) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(photo_id, tier) DO UPDATE SET data = excluded.data, width = excluded.width, height = excluded.height`
      )
      .run(id, tier, 1, t.mime, t.w, t.h, Buffer.from(t.data), Date.now())
  }
  row = read()
  if (!row) throw new RpcError('NOT_FOUND', 'thumbnail unavailable')
  return { data: row.data, mime: row.mime }
}

export function original({ id }: { id: number }): AssetFile {
  const l = locateOnline(id)
  const mime = MIME[l.ext]
  if (!mime || !(BROWSER_NATIVE[l.ext] || BROWSER_VIDEO[l.ext])) throw new RpcError('VALIDATION', 'format not browser-native')
  return { path: l.path, mime }
}

const previewInflight = new Map<number, Promise<AssetFile>>()
export function preview({ id }: { id: number }): Promise<AssetFile> {
  const existing = previewInflight.get(id)
  if (existing) return existing
  const p = (async (): Promise<AssetFile> => {
    const row = core.thumbs.get<PreviewRow>('SELECT path, version FROM previews WHERE photo_id = ?', id)
    if (row && row.version === previewVersion && existsSync(row.path)) {
      core.thumbs.q('UPDATE previews SET last_access = ? WHERE photo_id = ?').run(Date.now(), id)
      return { path: row.path, mime: 'image/jpeg' }
    }
    const l = locateOnline(id)
    const dir = join(core.env.cacheDir, 'previews', String(id % 256).padStart(2, '0'))
    mkdirSync(dir, { recursive: true })
    const out = join(dir, `${id}-${previewVersion}.jpg`)
    const r = await core.media.call<{ w: number; h: number; bytes: number }>('preview', { input: decodeInput(l), out, maxEdge: 2560 })
    core.thumbs
      .q(
        `INSERT INTO previews(photo_id, version, path, bytes, last_access) VALUES (?,?,?,?,?)
         ON CONFLICT(photo_id) DO UPDATE SET version = excluded.version, path = excluded.path, bytes = excluded.bytes, last_access = excluded.last_access`
      )
      .run(id, previewVersion, out, r.bytes, Date.now())
    return { path: out, mime: 'image/jpeg' }
  })().finally(() => previewInflight.delete(id))
  previewInflight.set(id, p)
  return p
}

const fullInflight = new Map<number, Promise<AssetFile>>()
/**
 * ck://full/<id>: full-resolution pixels. Browser-native originals are served as-is; everything else (RAW via the
 * sensor decode, HEIC, PSD, TIFF, …) is rendered once to a q92 JPEG (≤16384 px) and kept in the LRU cache.
 */
export function full({ id }: { id: number }): Promise<AssetFile> {
  const l = locateOnline(id)
  if (l.mt === 'video') throw new RpcError('VALIDATION', 'videos have no full-resolution still')
  const dims = core.sql.get<{ width: number | null; height: number | null }>('SELECT width, height FROM photos WHERE id = ?', id)
  if (BROWSER_NATIVE[l.ext] && !l.rotation && Math.max(dims?.width ?? 0, dims?.height ?? 0) <= 16384) {
    return Promise.resolve({ path: l.path, mime: MIME[l.ext] })
  }
  const name = `${id}-${contentTag(l)}${l.rotation ? `-r${l.rotation}` : ''}.jpg`
  const cached = fullCache.hit(name)
  if (cached) return Promise.resolve({ path: cached, mime: 'image/jpeg' })
  const running = fullInflight.get(id)
  if (running) return running
  const p = (async (): Promise<AssetFile> => {
    const tmp = fullCache.tmp(name)
    try {
      const r = await core.media.call<ViewerJpeg>('full', { input: decodeInput(l), out: tmp })
      if (r.capped) log.info('full render capped at 16384 px', { id, w: r.w, h: r.h })
      return { path: await fullCache.commit(tmp, name, `${id}-`), mime: 'image/jpeg' }
    } catch (err) {
      // Drop the partial render, then let the caller see the failure.
      await rm(tmp, { force: true })
      throw err
    }
  })().finally(() => fullInflight.delete(id))
  fullInflight.set(id, p)
  return p
}

export async function face({ faceId, size }: { faceId: number; size: number }): Promise<AssetBytes> {
  const hit = core.thumbs.val<Buffer>('SELECT data FROM face_crops WHERE face_id = ?', faceId)
  if (hit) return { data: hit, mime: 'image/webp' }
  const f = core.sql.get<FaceBoxRow>('SELECT photo_id, x, y, w, h FROM faces WHERE id = ?', faceId)
  if (!f) throw new RpcError('NOT_FOUND', 'face not found')
  const l = locateOnline(f.photo_id)
  const [data] = await core.media.call<Uint8Array[]>('faceCrops', { input: decodeInput(l), boxes: [f], size: Math.max(96, Math.min(size, 384)) })
  core.thumbs.q('INSERT OR REPLACE INTO face_crops(face_id, data, created_at) VALUES (?,?,?)').run(faceId, Buffer.from(data), Date.now())
  return { data, mime: 'image/webp' }
}

/** Arbitrary zoomed region (focus check): x,y,w,h normalised. */
export async function region(p: { id: number; x: number; y: number; w: number; h: number; size: number }): Promise<AssetBytes> {
  const l = locateOnline(p.id)
  const [data] = await core.media.call<Uint8Array[]>('regionCrops', {
    input: decodeInput(l),
    boxes: [{ x: p.x, y: p.y, w: p.w, h: p.h }],
    size: Math.max(64, Math.min(p.size, 1024))
  })
  return { data, mime: 'image/webp' }
}
