import { session, type Session } from 'electron'
import { appendFile, mkdir, readFile, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { log } from '../node/log'
import {
  BASEMAP_SOURCE,
  checkGatewayUrl,
  DEFAULT_ALLOWED_HOSTS,
  GEOCODER_HOSTS,
  isTilePath,
  mapPlan,
  mapUpstream,
  OfflineError,
  PACK_SOURCES,
  rewriteMapJson
} from './gateway'
import { Basemap, basemapTilePath } from './basemap'
import { MapStore, writeAtomic } from './map-store'
import { parseCkUrl } from './scheme'

/**
 * NetGateway (SYSTEM_ARCHITECTURE §4.4, PRD SYS-02): the only place the app talks to the network.
 * Hard offline switch, host allowlist, append-only egress log, on-disk cache for map tiles, pinned offline area
 * packs and the bundled world map (resources/map/world-lowzoom.pmtiles).
 * The renderer never reaches the internet: map resources are proxied through `ck://map/<source>/…`.
 * Decisions (offline/https/allowlist/map mapping) live in gateway.ts; this module does the I/O.
 */

let offline = false
let egressFile = ''
let store!: MapStore
let basemapFile = ''
let basemap: Promise<Basemap | null> | null = null

export function initNet(userData: string, resourcesDir: string): void {
  egressFile = join(userData, 'logs', 'egress.jsonl')
  store = new MapStore(join(userData, 'cache', 'tiles'), join(userData, 'maps', 'packs'))
  basemapFile = join(resourcesDir, 'map', 'world-lowzoom.pmtiles')
}

export function setOffline(v: boolean): void {
  offline = v
  log.info('offline mode', { on: v })
}
export const isOffline = (): boolean => offline

/**
 * Gateway traffic uses its own session: the default session (renderer) blocks every non-app request,
 * and gateway requests must not share cookies/cache with the renderer.
 */
let gw: Session | null = null
function gatewaySession(): Session {
  gw ??= session.fromPartition('ck-gateway', { cache: false })
  return gw
}

/** Hosts allowed for non-map traffic (model downloads, opt-in online place search); extended by feature modules. */
const allowedHosts = new Set([...DEFAULT_ALLOWED_HOSTS, ...GEOCODER_HOSTS])
export function allowHost(host: string): void {
  allowedHosts.add(host)
}

const UA = 'CKViewer/0.1 (+offline-first desktop photo manager)'

async function logEgress(host: string, purpose: string, res: Response): Promise<void> {
  const rec = { host, purpose, bytes: Number(res.headers.get('content-length') ?? 0), status: String(res.status) }
  try {
    await mkdir(dirname(egressFile), { recursive: true })
    await appendFile(egressFile, JSON.stringify({ t: new Date().toISOString(), ...rec }) + '\n')
  } catch (err) {
    // Logging must not break requests, but a gap in the user-visible egress record is worth a warning.
    log.warn('egress log write failed', { ...rec, err: String(err) })
  }
}

/** Newest-first egress records; malformed lines (e.g. a torn write) are skipped instead of hiding the whole log. */
export async function readEgressLog(limit = 500): Promise<unknown[]> {
  let text: string
  try {
    text = await readFile(egressFile, 'utf8')
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) log.warn('egress log unreadable', String(err))
    return []
  }
  const out: unknown[] = []
  let bad = 0
  for (const line of text.trim().split('\n').slice(-limit).reverse()) {
    if (!line) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      bad++
    }
  }
  if (bad) log.warn('egress log: skipped malformed lines', { bad })
  return out
}

/**
 * Generic gateway fetch for allowlisted hosts (model downloads, optional online services). `userUrl`: the user entered
 * this address, so its host need not be on the list; offline mode, https and the network log apply all the same.
 */
export async function gatewayFetch(url: string, init: RequestInit & { purpose: string; userUrl?: boolean }): Promise<Response> {
  const u = checkGatewayUrl(url, offline, init.userUrl ? null : allowedHosts)
  const { purpose, userUrl: _, ...rest } = init
  const res = await gatewaySession().fetch(url, { ...rest, headers: { 'User-Agent': UA, ...rest.headers } })
  void logEgress(u.hostname, purpose, res)
  return res
}

type MapData = { data: Buffer; type: string }
const inflight = new Map<string, Promise<MapData | null>>()

/** Cached bytes + their stored content type (octet-stream when the `.type` file is missing). */
async function readCached(file: string): Promise<MapData> {
  const type = await readFile(`${file}.type`, 'utf8').catch(() => 'application/octet-stream') // written after the data; may be absent
  return { data: await readFile(file), type }
}

/** Bundled world map tile for `ck://map/base/{z}/{x}/{y}.webp` (no network, works on a fresh offline install). */
async function bundledTile(path: string): Promise<MapData | null> {
  const t = basemapTilePath(path)
  if (!t) return null
  basemap ??= Basemap.open(basemapFile).then((b) => {
    if (!b) log.warn('bundled world map missing (run pnpm fetch:basemap)', { file: basemapFile })
    return b
  })
  const b = await basemap
  const data = b ? await b.tile(t.z, t.x, t.y) : null
  return data && b ? { data, type: b.type } : null
}

/** One upstream map request (offline refused); style/TileJSON documents get their URLs rewritten to ck://map. */
async function fetchUpstream(url: string, purpose: string): Promise<MapData | null> {
  if (offline) throw new OfflineError()
  const res = await gatewaySession().fetch(url, { headers: { 'User-Agent': UA } })
  void logEgress(new URL(url).hostname, purpose, res)
  if (!res.ok) return null
  const type = res.headers.get('content-type') ?? 'application/octet-stream'
  let data = Buffer.from(await res.arrayBuffer())
  if (type.includes('json')) data = Buffer.from(rewriteMapJson(data.toString('utf8')))
  return { data, type }
}

/** Map resource via pinned packs → cache → network (unless offline); bundled tiles for `base`. Null when unavailable. */
export async function mapResource(source: string, path: string, search: string): Promise<MapData | null> {
  if (source === BASEMAP_SOURCE) return bundledTile(path)
  const url = mapUpstream(source, path, search)
  if (!url) return null
  const key = `${source}${path}${search}`
  const existing = inflight.get(key)
  if (existing) return existing
  const p = (async (): Promise<MapData | null> => {
    const file = store.cacheFile(source, path + search)
    const [cached, pinned] = await Promise.all([
      stat(file).catch(() => null), // not cached yet
      store.pinned(source, path + search)
    ])
    const plan = mapPlan({ cachedMtimeMs: cached?.mtimeMs ?? null, pinned: pinned !== null, tile: isTilePath(path), now: Date.now(), offline })
    if (plan === 'pinned' && pinned) return readCached(pinned)
    if (plan === 'cache') return readCached(file)
    if (plan === 'none') return null
    const fallback = () => (pinned ? readCached(pinned) : cached ? readCached(file) : null)
    try {
      const r = await fetchUpstream(url, 'map')
      if (!r) return fallback()
      await writeAtomic(file, r.data, r.type)
      return r
    } catch (err) {
      log.warn('map fetch failed', { source, path, err: String(err) })
      return fallback()
    }
  })().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

export interface PackItemResult {
  ok: boolean
  bytes: number
  /** Parsed document when requested (`json: true`) and the resource is JSON. */
  json?: unknown
}

/** Stores one `ck://map/…` resource in a pack: kept if already there, copied from a fresh cache entry, else fetched. */
async function packItem(id: string, ckUrl: string, wantJson: boolean): Promise<PackItemResult> {
  const route = parseCkUrl(new URL(ckUrl))
  if (!route || route.host !== 'map' || !PACK_SOURCES.includes(route.source)) return { ok: false, bytes: 0 }
  const url = mapUpstream(route.source, route.path, route.search)
  if (!url) return { ok: false, bytes: 0 }
  const k = route.path + route.search
  const target = store.packFile(id, route.source, k)
  const done = (d: MapData): PackItemResult => ({
    ok: true,
    bytes: d.data.byteLength,
    ...(wantJson && d.type.includes('json') ? { json: JSON.parse(d.data.toString('utf8')) as unknown } : {})
  })
  if (await stat(target).catch(() => null)) return done(await readCached(target)) // resumed pack: already stored
  const file = store.cacheFile(route.source, k)
  const cached = await stat(file).catch(() => null) // not cached
  const fresh = cached && mapPlan({ cachedMtimeMs: cached.mtimeMs, pinned: false, tile: false, now: Date.now(), offline }) === 'cache'
  const d = fresh ? await readCached(file) : await fetchUpstream(url, 'map pack')
  if (!d) return { ok: false, bytes: 0 }
  await store.writePackItem(id, route.source, k, d.data, d.type)
  return done(d)
}

const PACK_CONCURRENCY = 6

/**
 * Main-side handlers for offline area packs (Core runs the job, main owns the files and the network).
 * `main.mapPacks.fetch` throws OfflineError when offline mode is on, so Core stops the download.
 */
export const mapMainHandlers = {
  'main.mapPacks.fetch': async ({ id, urls, json }: { id: string; urls: string[]; json?: boolean }): Promise<PackItemResult[]> => {
    if (offline) throw new OfflineError()
    const out: PackItemResult[] = new Array<PackItemResult>(urls.length)
    let next = 0
    const worker = async () => {
      while (next < urls.length) {
        const i = next++
        try {
          out[i] = await packItem(id, urls[i], json === true)
        } catch (err) {
          if (err instanceof OfflineError) throw err
          log.debug('map pack item failed', { url: urls[i], err: String(err) })
          out[i] = { ok: false, bytes: 0 }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PACK_CONCURRENCY, urls.length) }, worker))
    return out
  },
  'main.mapPacks.list': () => store.manifests(),
  'main.mapPacks.save': ({ id, manifest }: { id: string; manifest: unknown }) => store.writeManifest(id, manifest),
  'main.mapPacks.delete': ({ id }: { id: string }) => store.deletePack(id),
  'main.mapCache.evict': ({ budget }: { budget: number }) => store.evictCache(budget)
}

/** Unchecked fetch on the gateway session; callers enforce offline/allowlist/logging (LLM loopback/LAN endpoints). */
export function gatewayFetchRaw(url: string, init?: RequestInit): Promise<Response> {
  return gatewaySession().fetch(url, init)
}
