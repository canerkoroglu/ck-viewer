import { protocol } from 'electron'
import Database from 'better-sqlite3'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { peer, tryPeer } from './supervisor'
import { mapResource } from './net'
import { appAssetPath, appMime, parseCkUrl, parseRange, pendingStatus, pickThumb } from './scheme'
import { log } from '../node/log'

/**
 * `ck://` privileged scheme (ADR-003): numeric ids only, responses only for catalogued photos.
 *   ck://thumb/<id>/<tier>   ck://preview/<id>   ck://original/<id> (Range)   ck://face/<faceId>?s=
 *   ck://region/<id>?x&y&w&h&s   ck://map/<source>/<path>
 *   ck://full/<id>   full-resolution pixels (original if browser-native, else cached full decode; RAW from sensor data)
 *   ck://media/<id>  playable video (original or H.264 proxy; 202 + JSON {state, progress} while the proxy is prepared)
 *   ck://live/<id>   Live Photo motion part (same semantics as media)
 * URL validation lives in scheme.ts; this module only does the I/O.
 */

export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'ck', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: false } },
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } }
  ])
}

/** Serves the built renderer (inside app.asar) at app://ckviewer/…; paths are confined to `rendererDir`. */
export function handleAppScheme(rendererDir: string): void {
  const root = normalize(rendererDir + sep)
  protocol.handle('app', async (req) => {
    const file = appAssetPath(root, new URL(req.url).pathname)
    if (!file) return new Response('forbidden', { status: 403 })
    try {
      const data = await readFile(file)
      return new Response(new Uint8Array(data), { headers: { 'Content-Type': appMime(file) } })
    } catch {
      return new Response('not found', { status: 404 }) // not part of the bundle
    }
  })
}

interface ThumbRow {
  data: Buffer
  mime: string
  tier: number
}

/** Read-only view of thumbs.sqlite (Core is the writer); opened once the file exists. */
let thumbs: { exact: Database.Statement<[number, number], ThumbRow>; all: Database.Statement<[number], ThumbRow> } | null = null
function storedThumb(cacheDir: string, id: number, tier: number): ThumbRow | undefined {
  if (!thumbs) {
    const file = join(cacheDir, 'thumbs.sqlite')
    if (!existsSync(file)) return undefined
    const db = new Database(file, { readonly: true, fileMustExist: true })
    db.pragma('busy_timeout = 2000')
    db.pragma('mmap_size = 268435456')
    thumbs = {
      exact: db.prepare<[number, number], ThumbRow>('SELECT data, mime, tier FROM thumbnails WHERE photo_id = ? AND tier = ?'),
      all: db.prepare<[number], ThumbRow>('SELECT data, mime, tier FROM thumbnails WHERE photo_id = ?')
    }
  }
  // Nearly always there; the other sizes of a photo (up to ten times the bytes) are only read when it is not.
  return thumbs.exact.get(id, tier) ?? pickThumb(thumbs.all.all(id), tier)
}

const NO_STORE = { 'Cache-Control': 'no-store' }
const notFound = () => new Response('not found', { status: 404, headers: NO_STORE })
const bytes = (r: { data: Uint8Array; mime: string }) => new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.mime, ...NO_STORE } })

/** Thumbnails served from the read-only handle, flat [photoId, tier, …], sent to Core (the writer) to stamp `last_access`. */
let served: number[] = []
let servedTimer: NodeJS.Timeout | undefined
const SERVED_FLUSH_MS = 15_000

function flushServed(): void {
  clearTimeout(servedTimer)
  servedTimer = undefined
  const seen = served
  served = []
  tryPeer('core')
    ?.call<void>('asset.thumbsRead', { seen })
    .catch((err: unknown) => log.debug('thumbnail access stamps dropped', String(err)))
}

async function serveThumb(cacheDir: string, id: number, tier: number): Promise<Response> {
  const best = storedThumb(cacheDir, id, tier)
  if (best) {
    served.push(id, best.tier)
    if (served.length >= 8192) flushServed()
    else if (!servedTimer) {
      servedTimer = setTimeout(flushServed, SERVED_FLUSH_MS)
      servedTimer.unref()
    }
    return bytes(best)
  }
  return bytes(await peer('core').call<{ data: Uint8Array; mime: string }>('asset.thumb', { id, tier }, { timeoutMs: 60000 }))
}

/** Node stream → web stream (Node's and the DOM's ReadableStream typings differ only nominally). */
const webStream = (path: string, range?: { start: number; end: number }) => Readable.toWeb(createReadStream(path, range)) as ReadableStream

async function serveFile(path: string, mime: string, req: Request): Promise<Response> {
  const st = await stat(path)
  const range = parseRange(req.headers.get('range'), st.size)
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } })
  if (range) {
    return new Response(webStream(path, range), {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(range.end - range.start + 1),
        'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`,
        'Accept-Ranges': 'bytes',
        ...NO_STORE
      }
    })
  }
  return new Response(webStream(path), { headers: { 'Content-Type': mime, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes', ...NO_STORE } })
}

type FileRef = { path: string; mime: string }
type Pending = { pending: { state: string; progress: number | null; error: string | null } }

export function handleScheme(cacheDir: string): void {
  protocol.handle('ck', async (req) => {
    const route = parseCkUrl(new URL(req.url))
    if (!route) return notFound()
    try {
      switch (route.host) {
        case 'thumb':
          return await serveThumb(cacheDir, route.id, route.tier)
        case 'original': {
          const f = await peer('core').call<FileRef>('asset.original', { id: route.id })
          return await serveFile(f.path, f.mime, req)
        }
        case 'preview': {
          const f = await peer('core').call<FileRef>('asset.preview', { id: route.id }, { timeoutMs: 120000 })
          return await serveFile(f.path, f.mime, req)
        }
        case 'full': {
          const f = await peer('core').call<FileRef>('asset.full', { id: route.id }, { timeoutMs: 300000 })
          return await serveFile(f.path, f.mime, req)
        }
        case 'media':
        case 'live': {
          const r = await peer('core').call<FileRef | Pending>('asset.playable', { id: route.id, part: route.host }, { timeoutMs: 60000 })
          if ('pending' in r) {
            return new Response(JSON.stringify(r.pending), {
              status: pendingStatus(r.pending.state),
              headers: { 'Content-Type': 'application/json', 'Retry-After': '1', ...NO_STORE }
            })
          }
          return await serveFile(r.path, r.mime, req)
        }
        case 'face':
          return bytes(await peer('core').call<{ data: Uint8Array; mime: string }>('asset.face', { faceId: route.faceId, size: route.size }))
        case 'region':
          return bytes(await peer('core').call<{ data: Uint8Array; mime: string }>('asset.region', { id: route.id, ...route.box, size: route.size }))
        case 'map': {
          const r = await mapResource(route.source, route.path, route.search)
          if (!r) return new Response(null, { status: 204 })
          return new Response(new Uint8Array(r.data), {
            headers: { 'Content-Type': r.type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=86400' }
          })
        }
      }
    } catch (err) {
      log.debug('ck:// request failed', { url: req.url, err: String(err) })
      return new Response('unavailable', { status: 503, headers: NO_STORE })
    }
  })
}
