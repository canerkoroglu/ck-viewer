import { createHash } from 'node:crypto'
import { join } from 'node:path'

/**
 * Pure NetGateway policy (no Electron imports, unit-tested in tests/main-gateway.test.ts): offline switch, https-only,
 * host allowlist, map-source mapping and tile-cache decisions. net.ts performs the requests.
 */

export class OfflineError extends Error {
  constructor() {
    super('Offline mode is on')
    this.name = 'OfflineError'
  }
}

/** Map sources: key → upstream base URL. Only these hosts can be reached for maps. */
export const MAP_SOURCES: Readonly<Record<string, string>> = {
  ofm: 'https://tiles.openfreemap.org',
  osm: 'https://tile.openstreetmap.org',
  terrain: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium',
  // Sentinel-2 cloudless 2016 by EOX (CC BY 4.0): openly licensed satellite imagery.
  eox: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g'
}

/** Hosts allowed for non-map traffic (model downloads) before feature modules add their own. */
export const DEFAULT_ALLOWED_HOSTS: readonly string[] = [
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.hf.co',
  'cas-bridge.xethub.hf.co',
  'media.githubusercontent.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]

/** Exact allowlist entries plus the Hugging Face CDN families (`*.hf.co`, `*.huggingface.co`). */
export function hostAllowed(allowed: ReadonlySet<string>, host: string): boolean {
  return allowed.has(host) || host.endsWith('.hf.co') || host.endsWith('.huggingface.co')
}

/**
 * Gate for every non-map gateway request: offline blocks everything, then https only, then the allowlist.
 * Returns the parsed URL; throws OfflineError / Error with the reason otherwise.
 */
export function checkGatewayUrl(url: string, offline: boolean, allowed: ReadonlySet<string>): URL {
  if (offline) throw new OfflineError()
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error('https only')
  if (!hostAllowed(allowed, u.hostname)) throw new Error(`host not allowed: ${u.hostname}`)
  return u
}

/** Upstream URL for `ck://map/<source><path><search>`; null for unknown sources. */
export function mapUpstream(source: string, path: string, search: string): string | null {
  const base = Object.hasOwn(MAP_SOURCES, source) ? MAP_SOURCES[source] : undefined
  return base ? `${base}${path}${search}` : null
}

/** Rewrite upstream absolute URLs inside style/TileJSON documents to ck://map/… */
export function rewriteMapJson(text: string): string {
  let out = text
  for (const [key, base] of Object.entries(MAP_SOURCES)) out = out.split(base).join(`ck://map/${key}`)
  return out
}

/** Cached map resources expire after 30 days (still served while offline or when the upstream fails). */
export const TILE_TTL = 30 * 86400000

/** On-disk cache file of a map resource: `<dir>/<source>/<sha1[0:2]>/<sha1>` of path + query. */
export function tileCacheFile(dir: string, source: string, pathAndSearch: string): string {
  const h = createHash('sha1').update(pathAndSearch).digest('hex')
  return join(dir, source, h.slice(0, 2), h)
}

/** What to do for a map resource: serve the cache, go to the network, or report it unavailable (offline, no cache). */
export function mapPlan(cachedMtimeMs: number | null, now: number, offline: boolean): 'cache' | 'fetch' | 'none' {
  if (cachedMtimeMs !== null && (offline || now - cachedMtimeMs < TILE_TTL)) return 'cache'
  return offline ? 'none' : 'fetch'
}

/** Offline switch carried by Core's `settings.changed` event (`privacy.offline`); null for any other event. */
export function offlineFromCoreEvent(event: string, payload: unknown): boolean | null {
  if (event !== 'settings.changed' || !payload || typeof payload !== 'object') return null
  if (!('key' in payload) || payload.key !== 'privacy.offline') return null
  return 'value' in payload && payload.value === true
}
