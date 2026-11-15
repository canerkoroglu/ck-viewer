import { extname, join, normalize } from 'node:path'

/**
 * Pure request policy for the `app://` and `ck://` schemes (no Electron imports, unit-tested in tests/main-scheme.test.ts).
 * protocol.ts does the I/O; this module decides what a URL means and which bytes a Range asks for.
 */

/** Origin the packaged renderer is served from (file:// has no extra privileges once the fuse is flipped). */
export const APP_ORIGIN = 'app://ckviewer'

/** Frame/navigation URLs that belong to the app: the Vite dev server in development, app://ckviewer/ when packaged. */
export const appUrlMatcher =
  (rendererUrl: string | undefined) =>
  (url: string): boolean =>
    rendererUrl ? url.startsWith(rendererUrl) : url.startsWith(APP_ORIGIN + '/')

const RENDERER_SCHEMES = ['ck://', 'app://', 'data:', 'blob:', 'devtools://', 'chrome-extension://']

/** The renderer never reaches the network: only app origin, ck:, data:, blob:, devtools, and the dev server (+ its HMR socket). */
export function rendererRequestAllowed(url: string, rendererUrl: string | undefined): boolean {
  if (RENDERER_SCHEMES.some((s) => url.startsWith(s))) return true
  return !!rendererUrl && (url.startsWith(rendererUrl) || url.startsWith(rendererUrl.replace('http', 'ws')))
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

export const appMime = (file: string): string => APP_MIME[extname(file)] ?? 'application/octet-stream'

/**
 * File under `root` (normalised, ending in a separator) for an app:// pathname; null when the path escapes the root
 * or is not valid percent-encoding.
 */
export function appAssetPath(root: string, pathname: string): string | null {
  let rel: string
  try {
    rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname)
  } catch {
    return null // malformed escape (URIError): treated like any other path outside the bundle
  }
  const file = normalize(join(root, rel))
  return file.startsWith(root) ? file : null
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Thumbnail tiers ck://thumb serves (0 = embedded EXIF thumbnail). */
export const THUMB_TIERS: readonly number[] = [0, 160, 320, 640, 1024]

/** A ck:// request that passed validation; anything else is a 404. */
export type CkRoute =
  | { host: 'thumb'; id: number; tier: number }
  | { host: 'original' | 'preview' | 'full'; id: number }
  | { host: 'media' | 'live'; id: number }
  | { host: 'face'; faceId: number; size: number }
  | { host: 'region'; id: number; box: Box; size: number }
  | { host: 'map'; source: string; path: string; search: string }

const ID_RE = /^\d{1,12}$/

/** Validates a ck:// URL (ADR-003: numeric ids only, normalised region boxes, known thumbnail tiers). */
export function parseCkUrl(url: URL): CkRoute | null {
  const parts = url.pathname.split('/').filter(Boolean)
  const host = url.host
  if (host === 'map') return { host, source: parts[0] ?? '', path: '/' + parts.slice(1).join('/'), search: url.search }
  if (!parts[0] || !ID_RE.test(parts[0])) return null
  const id = Number(parts[0])
  switch (host) {
    case 'thumb': {
      const tier = Number(parts[1] ?? 320)
      return THUMB_TIERS.includes(tier) ? { host, id, tier } : null
    }
    case 'original':
    case 'preview':
    case 'full':
    case 'media':
    case 'live':
      return { host, id }
    case 'face':
      return { host, faceId: id, size: Number(url.searchParams.get('s') ?? 192) }
    case 'region': {
      const n = (k: string) => Number(url.searchParams.get(k))
      const box = { x: n('x'), y: n('y'), w: n('w'), h: n('h') }
      if (Object.values(box).some((v) => !Number.isFinite(v) || v < 0 || v > 1)) return null
      return { host, id, box, size: n('s') || 256 }
    }
    default:
      return null
  }
}

/** Best stored thumbnail for a tier: exact, else the next larger, else (small tiers only) the largest smaller one. */
export function pickThumb<T extends { tier: number }>(rows: readonly T[], tier: number): T | undefined {
  let exact: T | undefined
  let bigger: T | undefined
  let largest: T | undefined
  for (const r of rows) {
    if (r.tier === tier) exact ??= r
    else if (r.tier > tier && (!bigger || r.tier < bigger.tier)) bigger = r
    if (!largest || r.tier > largest.tier) largest = r
  }
  return exact ?? bigger ?? (tier <= 320 ? largest : undefined)
}

/** Inclusive byte range of a file. */
export interface ByteRange {
  start: number
  end: number
}

/**
 * Single-range `Range: bytes=…` against a file of `size` bytes (RFC 9110 §14.1.2):
 * null → serve the whole file (no/unsupported/invalid header), 'unsatisfiable' → 416, else the clamped range.
 * Only the first range of a multi-range request is honoured.
 */
export function parseRange(header: string | null, size: number): ByteRange | 'unsatisfiable' | null {
  const m = header ? /bytes=(\d*)-(\d*)/.exec(header) : null
  if (!m) return null
  const [, first, last] = m
  const start = first ? Number(first) : Math.max(0, size - Number(last))
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1
  if (start >= size) return 'unsatisfiable'
  // `bytes=500-100`: last-pos before first-pos makes the spec invalid; the header is ignored.
  if (end < start) return null
  return { start, end }
}

/** HTTP status for a ck://media|live proxy that is not ready yet. */
export const pendingStatus = (state: string): number => (state === 'unsupported' ? 415 : state === 'failed' ? 500 : 202)
