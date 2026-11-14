import { protocol } from 'electron'
import Database from 'better-sqlite3'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { peer } from './supervisor'
import { mapResource } from './net'
import { log } from '../node/log'

/**
 * `ck://` privileged scheme (ADR-003): numeric ids only, responses only for catalogued photos.
 *   ck://thumb/<id>/<tier>   ck://preview/<id>   ck://original/<id> (Range)   ck://face/<faceId>?s=
 *   ck://region/<id>?x&y&w&h&s   ck://map/<source>/<path>
 *   ck://full/<id>   full-resolution pixels (original if browser-native, else cached full decode; RAW from sensor data)
 *   ck://media/<id>  playable video (original or H.264 proxy; 202 + JSON {state, progress} while the proxy is prepared)
 *   ck://live/<id>   Live Photo motion part (same semantics as media)
 */

/** Origin the packaged renderer is served from (file:// has no extra privileges once the fuse is flipped). */
export const APP_ORIGIN = 'app://ckviewer'

export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'ck', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: false } },
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } }
  ])
}

const APP_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

/** Serves the built renderer (inside app.asar) at app://ckviewer/…; paths are confined to `rendererDir`. */
export function handleAppScheme(rendererDir: string): void {
  const root = normalize(rendererDir + sep)
  protocol.handle('app', async (req) => {
    const url = new URL(req.url)
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
    const file = normalize(join(root, rel))
    if (!file.startsWith(root)) return new Response('forbidden', { status: 403 })
    try {
      const data = await readFile(file)
      return new Response(new Uint8Array(data), { headers: { 'Content-Type': APP_MIME[extname(file)] ?? 'application/octet-stream' } })
    } catch {
      return new Response('not found', { status: 404 })
    }
  })
}

let thumbsDb: Database.Database | null = null
function thumbs(cacheDir: string): Database.Database | null {
  if (thumbsDb) return thumbsDb
  const file = join(cacheDir, 'thumbs.sqlite')
  if (!existsSync(file)) return null
  thumbsDb = new Database(file, { readonly: true, fileMustExist: true })
  thumbsDb.pragma('busy_timeout = 2000')
  return thumbsDb
}

const NO_STORE = { 'Cache-Control': 'no-store' }
const notFound = () => new Response('not found', { status: 404, headers: NO_STORE })
const isId = (s: string | undefined): s is string => !!s && /^\d{1,12}$/.test(s)

interface ThumbRow {
  data: Buffer
  mime: string
  tier: number
}

async function serveThumb(cacheDir: string, id: number, tier: number): Promise<Response> {
  const db = thumbs(cacheDir)
  const rows = (db?.prepare('SELECT data, mime, tier FROM thumbnails WHERE photo_id = ?').all(id) as ThumbRow[] | undefined) ?? []
  const exact = rows.find((r) => r.tier === tier)
  const bigger = rows.filter((r) => r.tier > tier).sort((a, b) => a.tier - b.tier)[0]
  const best = exact ?? bigger ?? (tier <= 320 ? rows.sort((a, b) => b.tier - a.tier)[0] : undefined)
  if (best) return new Response(new Uint8Array(best.data), { headers: { 'Content-Type': best.mime, ...NO_STORE } })
  const r = await peer('core').call<{ data: Uint8Array; mime: string }>('asset.thumb', { id, tier }, { timeoutMs: 60000 })
  return new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.mime, ...NO_STORE } })
}

async function serveFile(path: string, mime: string, req: Request): Promise<Response> {
  const st = await stat(path)
  const range = req.headers.get('range')
  const m = range ? /bytes=(\d*)-(\d*)/.exec(range) : null
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
    const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
    if (start >= st.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } })
    const stream = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
    return new Response(stream, {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Accept-Ranges': 'bytes',
        ...NO_STORE
      }
    })
  }
  const stream = Readable.toWeb(createReadStream(path)) as ReadableStream
  return new Response(stream, { headers: { 'Content-Type': mime, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes', ...NO_STORE } })
}

export function handleScheme(cacheDir: string): void {
  protocol.handle('ck', async (req) => {
    const url = new URL(req.url)
    const parts = url.pathname.split('/').filter(Boolean)
    try {
      switch (url.host) {
        case 'thumb': {
          if (!isId(parts[0])) return notFound()
          const tier = Number(parts[1] ?? 320)
          if (![0, 160, 320, 640, 1024].includes(tier)) return notFound()
          return await serveThumb(cacheDir, Number(parts[0]), tier)
        }
        case 'original': {
          if (!isId(parts[0])) return notFound()
          const f = await peer('core').call<{ path: string; mime: string }>('asset.original', { id: Number(parts[0]) })
          return await serveFile(f.path, f.mime, req)
        }
        case 'preview': {
          if (!isId(parts[0])) return notFound()
          const f = await peer('core').call<{ path: string; mime: string }>('asset.preview', { id: Number(parts[0]) }, { timeoutMs: 120000 })
          return await serveFile(f.path, f.mime, req)
        }
        case 'full': {
          if (!isId(parts[0])) return notFound()
          const f = await peer('core').call<{ path: string; mime: string }>('asset.full', { id: Number(parts[0]) }, { timeoutMs: 300000 })
          return await serveFile(f.path, f.mime, req)
        }
        case 'media':
        case 'live': {
          if (!isId(parts[0])) return notFound()
          const r = await peer('core').call<{ path: string; mime: string } | { pending: { state: string; progress: number | null; error: string | null } }>(
            'asset.playable',
            { id: Number(parts[0]), part: url.host },
            { timeoutMs: 60000 }
          )
          if ('pending' in r) {
            const status = r.pending.state === 'unsupported' ? 415 : r.pending.state === 'failed' ? 500 : 202
            return new Response(JSON.stringify(r.pending), { status, headers: { 'Content-Type': 'application/json', 'Retry-After': '1', ...NO_STORE } })
          }
          return await serveFile(r.path, r.mime, req)
        }
        case 'face': {
          if (!isId(parts[0])) return notFound()
          const r = await peer('core').call<{ data: Uint8Array; mime: string }>('asset.face', {
            faceId: Number(parts[0]),
            size: Number(url.searchParams.get('s') ?? 192)
          })
          return new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.mime, ...NO_STORE } })
        }
        case 'region': {
          if (!isId(parts[0])) return notFound()
          const n = (k: string) => Number(url.searchParams.get(k))
          const box = { x: n('x'), y: n('y'), w: n('w'), h: n('h') }
          if (Object.values(box).some((v) => !Number.isFinite(v) || v < 0 || v > 1)) return notFound()
          const r = await peer('core').call<{ data: Uint8Array; mime: string }>('asset.region', { id: Number(parts[0]), ...box, size: n('s') || 256 })
          return new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.mime, ...NO_STORE } })
        }
        case 'map': {
          const [source, ...rest] = parts
          const r = await mapResource(source, '/' + rest.join('/'), url.search)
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
    return notFound()
  })
}
