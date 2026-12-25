import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { t } from '@shared/i18n'

/**
 * Pure NetGateway policy (no Electron imports, unit-tested in tests/main-gateway.test.ts): offline switch, https-only,
 * host allowlist, map-source mapping and tile-cache decisions. net.ts performs the requests.
 */

export class OfflineError extends Error {
  constructor() {
    super(t('dialogs.offline'))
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

/** `ck://map/base/{z}/{x}/{y}.webp`: the bundled world map (resources/map/world-lowzoom.pmtiles), never fetched. */
export const BASEMAP_SOURCE = 'base'

/**
 * Sources an offline area pack may download in bulk. OpenStreetMap's own tile servers are excluded: their usage
 * policy forbids bulk/offline downloading (https://operations.osmfoundation.org/policies/tiles/).
 */
export const PACK_SOURCES: readonly string[] = ['ofm', 'terrain', 'eox']

/** Optional online place search (GEO-08, off by default): Photon by Komoot and the OSMF Nominatim instance. */
export const GEOCODER_HOSTS: readonly string[] = ['photon.komoot.io', 'nominatim.openstreetmap.org']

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
 * Gate for every non-map gateway request: offline blocks everything, then https only, then the allowlist (`null`: an
 * address the user entered, any host).
 * Returns the parsed URL; throws OfflineError / Error with the reason otherwise.
 */
export function checkGatewayUrl(url: string, offline: boolean, allowed: ReadonlySet<string> | null): URL {
  if (offline) throw new OfflineError()
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error('https only')
  if (allowed && !hostAllowed(allowed, u.hostname)) throw new Error(`host not allowed: ${u.hostname}`)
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

/** A z/x/y tile path (`/…/{z}/{x}/{y}.ext`, optional `@2x`): immutable content, unlike style/TileJSON/sprite documents. */
export function isTilePath(path: string): boolean {
  return /\/\d{1,2}\/\d{1,7}\/\d{1,7}(@2x)?\.[a-z0-9]+$/i.test(path)
}

export interface MapLookup {
  /** mtime of the regular cache entry, null when not cached. */
  cachedMtimeMs: number | null
  /** An offline area pack holds this resource. */
  pinned: boolean
  /** The resource is a z/x/y tile (see isTilePath). */
  tile: boolean
  now: number
  offline: boolean
}

/**
 * Where a map resource comes from. Pinned pack tiles are served first (they never expire and are exempt from cache
 * eviction); pinned documents (style, TileJSON, sprites, glyphs) only when offline, so an online session keeps
 * following upstream versions. Then the regular cache (fresh, or any age while offline), then the network.
 * A failed fetch falls back to pinned, then stale cache (net.ts).
 */
export function mapPlan(l: MapLookup): 'pinned' | 'cache' | 'fetch' | 'none' {
  if (l.pinned && (l.tile || l.offline)) return 'pinned'
  if (l.cachedMtimeMs !== null && (l.offline || l.now - l.cachedMtimeMs < TILE_TTL)) return 'cache'
  return l.offline ? 'none' : 'fetch'
}

/** Oldest-first files to delete so the cache total fits `budget` bytes (pack stores are never passed in). */
export function evictionPlan(files: readonly { path: string; size: number; mtimeMs: number }[], budget: number): string[] {
  let total = files.reduce((n, f) => n + f.size, 0)
  const out: string[] = []
  for (const f of [...files].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= budget) break
    total -= f.size
    out.push(f.path)
  }
  return out
}

/** Offline area pack ids are generated by Core (`p<base36>`); anything else could escape the pack directory. */
export const validPackId = (id: string): boolean => /^p[a-z0-9]{4,24}$/.test(id)

/** Offline switch carried by Core's `settings.changed` event (`privacy.offline`); null for any other event. */
export function offlineFromCoreEvent(event: string, payload: unknown): boolean | null {
  if (event !== 'settings.changed' || !payload || typeof payload !== 'object') return null
  if (!('key' in payload) || payload.key !== 'privacy.offline') return null
  return 'value' in payload && payload.value === true
}
