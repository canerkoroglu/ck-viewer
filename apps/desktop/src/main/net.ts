import { session, type Session } from 'electron'
import { appendFile, mkdir, readFile, stat, writeFile, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { log } from '../node/log'
import { checkGatewayUrl, DEFAULT_ALLOWED_HOSTS, mapPlan, mapUpstream, rewriteMapJson, tileCacheFile } from './gateway'

/**
 * NetGateway (SYSTEM_ARCHITECTURE §4.4, PRD SYS-02): the only place the app talks to the network.
 * Hard offline switch, host allowlist, append-only egress log, on-disk cache for map tiles.
 * The renderer never reaches the internet: map resources are proxied through `ck://map/<source>/…`.
 * Decisions (offline/https/allowlist/map mapping) live in gateway.ts; this module does the I/O.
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

/** Hosts allowed for non-map traffic (model downloads); extended by feature modules. */
const allowedHosts = new Set(DEFAULT_ALLOWED_HOSTS)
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

/** Generic gateway fetch for allowlisted hosts (model downloads, optional online services). */
export async function gatewayFetch(url: string, init: RequestInit & { purpose: string }): Promise<Response> {
  const u = checkGatewayUrl(url, offline, allowedHosts)
  const { purpose, ...rest } = init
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

/** Map resource via cache → network (unless offline). Returns null when unavailable. */
export async function mapResource(source: string, path: string, search: string): Promise<MapData | null> {
  const url = mapUpstream(source, path, search)
  if (!url) return null
  const key = `${source}${path}${search}`
  const existing = inflight.get(key)
  if (existing) return existing
  const p = (async (): Promise<MapData | null> => {
    const file = tileCacheFile(tileCacheDir, source, path + search)
    const cached = await stat(file).catch(() => null) // not cached yet
    const plan = mapPlan(cached?.mtimeMs ?? null, Date.now(), offline)
    if (plan === 'cache') return readCached(file)
    if (plan === 'none') return null
    try {
      const res = await gatewaySession().fetch(url, { headers: { 'User-Agent': UA } })
      void logEgress(new URL(url).hostname, 'map', res)
      if (!res.ok) return cached ? readCached(file) : null
      const type = res.headers.get('content-type') ?? 'application/octet-stream'
      let data = Buffer.from(await res.arrayBuffer())
      if (type.includes('json')) data = Buffer.from(rewriteMapJson(data.toString('utf8')))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file + '.tmp', data)
      await rename(file + '.tmp', file)
      await writeFile(`${file}.type`, type)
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
