import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { rename, rm, stat, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { BROWSER_NATIVE, BROWSER_VIDEO } from '@shared/formats'
import type { ProxyStatusDTO } from '@shared/types'
import { core } from './ctx'
import { THUMB_TIERS } from './db'
import { absPath, decodeInput, locate, locateMany, locateOnline, type PhotoLocator } from './photos'
import { setting } from './settings'
import { renderNow } from './tasks/media-tasks'
import type { ThumbTier, ViewerJpeg, Playable } from '../media/decode'
import type { HelperTranscode, HelperVideo } from '../media/imageio'
import { chunks, qs } from './util'
import { log } from '../node/log'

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

/** 2: RAW previews come from the full sensor decode (ck-imageio) instead of the embedded camera JPEG. */
const previewVersion = 2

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

// ---------------------------------------------------------------------------------------------
// Disk caches with an LRU byte budget: full-resolution decodes (ck://full) and playback proxies (ck://media|live).

const GB = 1024 ** 3

/** Flat directory of derived files; the index is rebuilt from disk on first use, so restarts keep the cache. */
class DiskLru {
  private index: Map<string, { size: number; at: number }> | null = null
  constructor(
    private readonly sub: string,
    private readonly budget: () => number
  ) {}
  get dir(): string {
    return join(core.env.cacheDir, this.sub)
  }
  private load(): Map<string, { size: number; at: number }> {
    if (this.index) return this.index
    mkdirSync(this.dir, { recursive: true })
    const idx = new Map<string, { size: number; at: number }>()
    for (const name of readdirSync(this.dir)) {
      if (name.includes('.part')) {
        void rm(join(this.dir, name), { force: true })
        continue
      }
      try {
        const s = statSync(join(this.dir, name))
        idx.set(name, { size: s.size, at: s.mtimeMs })
      } catch {
        /* raced with eviction */
      }
    }
    this.index = new Map([...idx].sort((a, b) => a[1].at - b[1].at))
    return this.index
  }
  /** Path if cached (and marks it recently used). */
  hit(name: string): string | null {
    const idx = this.load()
    const e = idx.get(name)
    const p = join(this.dir, name)
    if (!e) return null
    if (!existsSync(p)) {
      idx.delete(name)
      return null
    }
    idx.delete(name)
    e.at = Date.now()
    idx.set(name, e)
    void utimes(p, new Date(), new Date()).catch(() => undefined)
    return p
  }
  tmp(name: string): string {
    this.load()
    return join(this.dir, name.replace(/(\.[a-z0-9]+)$/, '.part$1'))
  }
  /** Moves a finished temp file in, drops older versions for the same photo (`prefix`), then evicts to budget. */
  async commit(tmp: string, name: string, prefix: string): Promise<string> {
    const idx = this.load()
    const p = join(this.dir, name)
    await rename(tmp, p)
    for (const k of [...idx.keys()]) if (k !== name && k.startsWith(prefix)) await this.drop(k)
    idx.delete(name)
    idx.set(name, { size: (await stat(p)).size, at: Date.now() })
    let total = 0
    for (const e of idx.values()) total += e.size
    const max = this.budget()
    for (const k of [...idx.keys()]) {
      if (total <= max || k === name) continue
      total -= idx.get(k)!.size
      await this.drop(k)
    }
    return p
  }
  private async drop(name: string): Promise<void> {
    this.index?.delete(name)
    await unlink(join(this.dir, name)).catch(() => undefined)
  }
}

const fullCache = new DiskLru('full', () => setting('media.fullCacheGB') * GB)
const proxyCache = new DiskLru('proxy', () => setting('media.proxyCacheGB') * GB)

/** Cache key part that changes when the original's content changes. */
const contentTag = (l: PhotoLocator) => `${l.size.toString(36)}-${l.quickHash ? l.quickHash.subarray(0, 6).toString('hex') : 'x'}`

const fullInflight = new Map<number, Promise<AssetFile>>()
/**
 * ck://full/<id>: full-resolution pixels. Browser-native originals are served as-is; everything else (RAW via the
 * sensor decode, HEIC, PSD, TIFF, …) is rendered once to a q92 JPEG (≤16384 px) and kept in the LRU cache.
 */
function full({ id }: { id: number }): Promise<AssetFile> {
  const l = locateOnline(id)
  if (l.mt === 'video') throw new RpcError('VALIDATION', 'videos have no full-resolution still')
  const dims = core.sql.q('SELECT width, height FROM photos WHERE id = ?').get(id) as { width: number | null; height: number | null } | undefined
  if (BROWSER_NATIVE[l.ext] && Math.max(dims?.width ?? 0, dims?.height ?? 0) <= 16384) return Promise.resolve({ path: l.path, mime: MIME[l.ext] })
  const name = `${id}-${contentTag(l)}.jpg`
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
      await rm(tmp, { force: true })
      throw err
    }
  })().finally(() => fullInflight.delete(id))
  fullInflight.set(id, p)
  return p
}

type Part = 'media' | 'live'

/** Playable stream, or the proxy state while a playable copy is being prepared (main answers 202). */
export type PlayableAsset = { path: string; mime: string } | { pending: ProxyStatusDTO }

interface VideoSource {
  path: string
  ext: string
  playable: Playable
  /** Proxy file name; changes with the source content. */
  name: string
}

interface ProxyJob {
  progress: number
  promise: Promise<string>
}
const proxyJobs = new Map<string, ProxyJob>()
const proxyErrors = new Map<string, string>()
const motionPlayable = new Map<string, Playable>()
let progressHooked = false

const jobKey = (id: number, part: Part) => `${part}:${id}`

function emitProxy(id: number, part: Part, s: ProxyStatusDTO): void {
  core.emit('media.proxy.progress', { id, part, state: s.state, progress: s.progress, error: s.error })
}

function hookProgress(): void {
  if (progressHooked) return
  progressHooked = true
  core.media.on<{ key: string; progress: number }>('media.transcode.progress', ({ key, progress }) => {
    const job = proxyJobs.get(key)
    if (!job) return
    job.progress = progress
    const [part, id] = key.split(':')
    emitProxy(Number(id), part as Part, { state: 'transcoding', progress, error: null })
  })
}

/** Resolves the video behind ck://media (primary video file) or ck://live (Live Photo motion sidecar). */
async function videoSource(id: number, part: Part): Promise<VideoSource> {
  const l = locateOnline(id)
  if (part === 'media') {
    if (l.mt !== 'video') throw new RpcError('VALIDATION', 'not a video')
    let row = core.sql.q('SELECT playable FROM photos WHERE id = ?').get(id) as { playable: Playable | null }
    if (!row.playable) {
      // Not rendered with the helper yet: probe now and remember.
      const v = await core.media.call<HelperVideo | null>('probeVideo', { path: l.path })
      const playable: Playable = v ? v.playable : l.ext === 'webm' ? 'native' : 'unsupported'
      core.sql.q('UPDATE photos SET playable = ?, video_codec = coalesce(?, video_codec) WHERE id = ?').run(playable, v?.codec ?? null, id)
      row = { playable }
    }
    return { path: l.path, ext: l.ext, playable: row.playable!, name: `m${id}-${contentTag(l)}.mp4` }
  }
  const m = core.sql
    .q(
      `SELECT d.rel_path, f.name, f.ext, f.size, f.mtime_ms FROM files f JOIN folders d ON d.id = f.folder_id
       WHERE f.photo_id = ? AND f.role = 'sidecar_other' AND f.status = 'present' ORDER BY f.id LIMIT 1`
    )
    .get(id) as { rel_path: string; name: string; ext: string; size: number; mtime_ms: number } | undefined
  if (!m) throw new RpcError('NOT_FOUND', 'no Live Photo motion file')
  const root = core.sql.q('SELECT current_path FROM roots WHERE id = ?').get(l.rootId) as { current_path: string }
  const path = absPath(root.current_path, m.rel_path, m.name)
  const tag = `${m.size.toString(36)}-${Math.floor(m.mtime_ms).toString(36)}`
  let playable = motionPlayable.get(`${path}:${tag}`)
  if (!playable) {
    const v = await core.media.call<HelperVideo | null>('probeVideo', { path })
    playable = v ? v.playable : 'unsupported'
    motionPlayable.set(`${path}:${tag}`, playable)
  }
  return { path, ext: m.ext, playable, name: `l${id}-${tag}.mp4` }
}

function startProxy(id: number, part: Part, src: VideoSource): ProxyJob {
  const key = jobKey(id, part)
  const existing = proxyJobs.get(key)
  if (existing) return existing
  hookProgress()
  proxyErrors.delete(key)
  const tmp = proxyCache.tmp(src.name)
  const job: ProxyJob = {
    progress: 0,
    promise: (async () => {
      try {
        await core.media.call<HelperTranscode>('transcode', { path: src.path, out: tmp, key })
        const path = await proxyCache.commit(tmp, src.name, src.name.slice(0, src.name.indexOf('-') + 1))
        emitProxy(id, part, { state: 'ready', progress: 1, error: null })
        return path
      } catch (err) {
        await rm(tmp, { force: true })
        const msg = err instanceof Error ? err.message : String(err)
        proxyErrors.set(key, msg)
        emitProxy(id, part, { state: 'failed', progress: null, error: msg })
        log.warn('proxy transcode failed', { id, part, err: msg })
        throw err
      } finally {
        proxyJobs.delete(key)
      }
    })()
  }
  job.promise.catch(() => undefined)
  proxyJobs.set(key, job)
  emitProxy(id, part, { state: 'transcoding', progress: 0, error: null })
  return job
}

/** `photo.proxyStatus`: state of the playable copy; `start` begins the transcode when one is needed. */
export async function proxyStatus(id: number, part: Part = 'media', start = false): Promise<ProxyStatusDTO> {
  const src = await videoSource(id, part)
  if (src.playable === 'native') return { state: 'native', progress: null, error: null }
  if (src.playable === 'unsupported') return { state: 'unsupported', progress: null, error: 'This video format cannot be decoded on this Mac' }
  if (proxyCache.hit(src.name)) return { state: 'ready', progress: 1, error: null }
  const key = jobKey(id, part)
  const job = proxyJobs.get(key) ?? (start ? startProxy(id, part, src) : null)
  if (job) return { state: 'transcoding', progress: job.progress, error: null }
  const error = proxyErrors.get(key)
  return error ? { state: 'failed', progress: null, error } : { state: 'idle', progress: null, error: null }
}

const VIDEO_MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }

/** ck://media/<id> and ck://live/<id>: the original when Chromium plays it, else the cached / on-demand H.264 proxy. */
async function playableAsset({ id, part }: { id: number; part: Part }): Promise<PlayableAsset> {
  const src = await videoSource(id, part)
  if (src.playable === 'native') return { path: src.path, mime: VIDEO_MIME[src.ext] ?? 'video/mp4' }
  if (src.playable === 'unsupported') return { pending: { state: 'unsupported', progress: null, error: 'unsupported video format' } }
  const hit = proxyCache.hit(src.name)
  if (hit) return { path: hit, mime: 'video/mp4' }
  const key = jobKey(id, part)
  // A failed proxy is retried only through photo.proxyStatus({start: true}); a request just reports the failure.
  const error = proxyErrors.get(key)
  if (error && !proxyJobs.has(key)) return { pending: { state: 'failed', progress: null, error } }
  const job = startProxy(id, part, src)
  return { pending: { state: 'transcoding', progress: job.progress, error: null } }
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
  'asset.exists': exists,
  'asset.full': full,
  'asset.playable': playableAsset
}
