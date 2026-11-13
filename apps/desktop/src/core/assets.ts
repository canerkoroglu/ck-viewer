import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { BROWSER_NATIVE, BROWSER_VIDEO } from '@shared/formats'
import { core } from './ctx'
import { THUMB_TIERS } from './db'
import { decodeInput, locate, locateMany, locateOnline } from './photos'
import { renderNow } from './tasks/media-tasks'
import type { ThumbTier } from '../media/decode'
import { chunks, qs } from './util'

/**
 * Asset lookups for main's `ck://` protocol handler. Main only ever sees numeric ids from the renderer;
 * paths are resolved here and only for catalogued photos in online roots.
 */

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', bmp: 'image/bmp', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm'
}

export interface AssetBytes {
  data: Uint8Array
  mime: string
}
export interface AssetFile {
  path: string
  mime: string
}

const previewVersion = 1

async function thumb({ id, tier }: { id: number; tier: number }): Promise<AssetBytes> {
  const read = () =>
    core.thumbs
      .q('SELECT data, mime FROM thumbnails WHERE photo_id = ? AND tier = ?')
      .get(id, tier) as { data: Buffer; mime: string } | undefined
  let row = read()
  if (row) return { data: row.data, mime: row.mime }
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

function original({ id }: { id: number }): AssetFile {
  const l = locateOnline(id)
  const mime = MIME[l.ext]
  if (!mime || !(BROWSER_NATIVE[l.ext] || BROWSER_VIDEO[l.ext])) throw new RpcError('VALIDATION', 'format not browser-native')
  return { path: l.path, mime }
}

const previewInflight = new Map<number, Promise<AssetFile>>()
function preview({ id }: { id: number }): Promise<AssetFile> {
  const existing = previewInflight.get(id)
  if (existing) return existing
  const p = (async (): Promise<AssetFile> => {
    const row = core.thumbs.q('SELECT path, version FROM previews WHERE photo_id = ?').get(id) as { path: string; version: number } | undefined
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

async function face({ faceId, size }: { faceId: number; size: number }): Promise<AssetBytes> {
  const hit = core.thumbs.q('SELECT data FROM face_crops WHERE face_id = ?').get(faceId) as { data: Buffer } | undefined
  if (hit) return { data: hit.data, mime: 'image/webp' }
  const f = core.sql.q('SELECT photo_id, x, y, w, h FROM faces WHERE id = ?').get(faceId) as
    | { photo_id: number; x: number; y: number; w: number; h: number }
    | undefined
  if (!f) throw new RpcError('NOT_FOUND', 'face not found')
  const l = locateOnline(f.photo_id)
  const [data] = await core.media.call<Uint8Array[]>('faceCrops', { input: decodeInput(l), boxes: [f], size: Math.max(96, Math.min(size, 384)) })
  core.thumbs.q('INSERT OR REPLACE INTO face_crops(face_id, data, created_at) VALUES (?,?,?)').run(faceId, Buffer.from(data), Date.now())
  return { data, mime: 'image/webp' }
}

/** Arbitrary zoomed region (focus check): x,y,w,h normalised. */
async function region(p: { id: number; x: number; y: number; w: number; h: number; size: number }): Promise<AssetBytes> {
  const l = locateOnline(p.id)
  const [data] = await core.media.call<Uint8Array[]>('regionCrops', {
    input: decodeInput(l),
    boxes: [{ x: p.x, y: p.y, w: p.w, h: p.h }],
    size: Math.max(64, Math.min(p.size, 1024))
  })
  return { data, mime: 'image/webp' }
}

/** Paths for privileged OS operations in main (reveal, trash, drag-out). */
function paths({ ids }: { ids: number[] }): { id: number; path: string; online: boolean; size: number; sidecar: string | null }[] {
  return locateMany(ids).map((l) => ({
    id: l.photoId,
    path: l.path,
    online: l.rootStatus === 'online' && l.fileStatus === 'present',
    size: l.size,
    sidecar: l.sidecar
  }))
}

/** Main moved these originals to the OS trash: journal + remove from catalog (LIB-12). */
async function trashed({ ids, batchId }: { ids: number[]; batchId: number }): Promise<void> {
  const now = Date.now()
  const rows = locateMany(ids)
  core.sql.tx(() => {
    const j = core.sql.q(`INSERT INTO file_ops_journal(batch_id, op, file_id, from_path, status, applied_at) VALUES (?, 'trash', NULL, ?, 'applied', ?)`)
    for (const l of rows) j.run(batchId, l.path, now)
    for (const c of chunks(ids)) core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
  })
  for (const c of chunks(ids)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
  await core.hooks.emit('photos.removed', { ids })
  core.emit('query.invalidated', { reason: 'trash' })
  core.emit('library.changed', {})
}

function exists({ id }: { id: number }): boolean {
  return !!locate(id)
}

export const assetHandlers = {
  'asset.thumb': thumb,
  'asset.original': original,
  'asset.preview': preview,
  'asset.face': face,
  'asset.region': region,
  'asset.paths': paths,
  'asset.trashed': trashed,
  'asset.exists': exists
}
