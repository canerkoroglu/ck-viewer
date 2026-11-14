import { session, type Session } from 'electron'
import { appendFile, mkdir, readFile, stat, writeFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { log } from '../node/log'

/**
 * NetGateway (SYSTEM_ARCHITECTURE §4.4, PRD SYS-02): the only place the app talks to the network.
 * Hard offline switch, host allowlist, append-only egress log, on-disk cache for map tiles.
 * The renderer never reaches the internet: map resources are proxied through `ck://map/<source>/…`.
 */

let offline = false
let egressFile = ''
let tileCacheDir = ''

export function initNet(userData: string): void {
  egressFile = join(userData, 'logs', 'egress.jsonl')
  tileCacheDir = join(userData, 'cache', 'tiles')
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

/** Map sources: key → upstream base URL. Only these hosts can be reached for maps. */
export const MAP_SOURCES: Record<string, string> = {
  ofm: 'https://tiles.openfreemap.org',
  osm: 'https://tile.openstreetmap.org',
  terrain: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium',
  // Sentinel-2 cloudless 2016 by EOX (CC BY 4.0): openly licensed satellite imagery.
  eox: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g'
}

/** Hosts allowed for non-map traffic (model downloads); extended by feature modules. */
const allowedHosts = new Set([
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.hf.co',
  'cas-bridge.xethub.hf.co',
  'media.githubusercontent.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])
export function allowHost(host: string): void {
  allowedHosts.add(host)
}
const hostAllowed = (h: string) => allowedHosts.has(h) || h.endsWith('.hf.co') || h.endsWith('.huggingface.co') || h.endsWith('.xethub.hf.co')

const UA = 'CKViewer/0.1 (+offline-first desktop photo manager)'

async function logEgress(rec: { host: string; purpose: string; bytes: number; status: string }): Promise<void> {
  try {
    await mkdir(dirname(egressFile), { recursive: true })
    await appendFile(egressFile, JSON.stringify({ t: new Date().toISOString(), ...rec }) + '\n')
  } catch {
    /* logging must not break requests */
  }
}

export async function readEgressLog(limit = 500): Promise<unknown[]> {
  try {
    const lines = (await readFile(egressFile, 'utf8')).trim().split('\n')
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as unknown)
  } catch {
    return []
  }
}

export class OfflineError extends Error {
  constructor() {
    super('Offline mode is on')
    this.name = 'OfflineError'
  }
}

/** Generic gateway fetch for allowlisted hosts (model downloads, optional online services). */
export async function gatewayFetch(url: string, init: RequestInit & { purpose: string }): Promise<Response> {
  if (offline) throw new OfflineError()
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error('https only')
  if (!hostAllowed(u.hostname)) throw new Error(`host not allowed: ${u.hostname}`)
  const { purpose, ...rest } = init
  const res = await gatewaySession().fetch(url, { ...rest, headers: { 'User-Agent': UA, ...rest.headers } })
  void logEgress({ host: u.hostname, purpose, bytes: Number(res.headers.get('content-length') ?? 0), status: String(res.status) })
  return res
}

const TILE_TTL = 30 * 86400000
const inflight = new Map<string, Promise<{ data: Buffer; type: string } | null>>()

function cachePath(source: string, path: string): string {
  const h = createHash('sha1').update(path).digest('hex')
  return join(tileCacheDir, source, h.slice(0, 2), h)
}

/** Rewrite upstream absolute URLs inside style/TileJSON documents to ck://map/… */
function rewriteJson(text: string): string {
  let out = text
  for (const [key, base] of Object.entries(MAP_SOURCES)) out = out.split(base).join(`ck://map/${key}`)
  return out
}

/** Map resource via cache → network (unless offline). Returns null when unavailable. */
export async function mapResource(source: string, path: string, search: string): Promise<{ data: Buffer; type: string } | null> {
  const base = MAP_SOURCES[source]
  if (!base) return null
  const key = `${source}${path}${search}`
  const existing = inflight.get(key)
  if (existing) return existing
  const p = (async () => {
    const file = cachePath(source, path + search)
    const meta = `${file}.type`
    const cached = await stat(file).catch(() => null)
    if (cached && (offline || Date.now() - cached.mtimeMs < TILE_TTL)) {
      const type = await readFile(meta, 'utf8').catch(() => 'application/octet-stream')
      return { data: await readFile(file), type }
    }
    if (offline) return null
    try {
      const url = `${base}${path}${search}`
      const res = await gatewaySession().fetch(url, { headers: { 'User-Agent': UA } })
      void logEgress({ host: new URL(url).hostname, purpose: 'map', bytes: Number(res.headers.get('content-length') ?? 0), status: String(res.status) })
      if (!res.ok) return cached ? { data: await readFile(file), type: await readFile(meta, 'utf8').catch(() => 'application/octet-stream') } : null
      const type = res.headers.get('content-type') ?? 'application/octet-stream'
      let data = Buffer.from(await res.arrayBuffer())
      if (type.includes('json')) data = Buffer.from(rewriteJson(data.toString('utf8')))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file + '.tmp', data)
      await rename(file + '.tmp', file)
      await writeFile(meta, type)
      return { data, type }
    } catch (err) {
      log.warn('map fetch failed', { source, path, err: String(err) })
      return cached ? { data: await readFile(file), type: 'application/octet-stream' } : null
    }
  })().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** Unchecked fetch on the gateway session; callers enforce offline/allowlist/logging (LLM loopback/LAN endpoints). */
export function gatewayFetchRaw(url: string, init?: RequestInit): Promise<Response> {
  return gatewaySession().fetch(url, init)
}
