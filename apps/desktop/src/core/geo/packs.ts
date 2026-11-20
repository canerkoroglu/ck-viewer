import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { BBoxSchema, type BBox, type MapPackBase, type MapPackDTO, type MapPackEstimateDTO } from '@shared/contract/geo'
import { core } from '../ctx'
import { log } from '../../node/log'
import { cancelJob, JobCancelled, startJob, type JobHandle } from '../scheduler'

/**
 * Offline area packs (GEO-07): every tile of an area and zoom range, plus the style documents, sprites and glyphs the
 * chosen map needs, downloaded through the NetGateway (main.mapPacks.*) into a pinned store that the tile cache's
 * TTL and eviction never touch. Core plans and runs the job (job center); main owns the files and the network.
 */

export interface PackArea {
  bbox: BBox
  minZoom: number
  maxZoom: number
  base: MapPackBase
  terrain: boolean
  buildings: boolean
}

/** Largest pack (resources): ~1–3 GB of vector tiles; bigger areas must be split or use a lower max zoom. */
export const MAX_PACK_ITEMS = 60000
const MAX_LAT = 85.0511287798

export interface TileRange {
  z: number
  x0: number
  x1: number
  y0: number
  y1: number
}

const tileX = (lon: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)))
function tileY(lat: number, n: number): number {
  const r = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180
  return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n)))
}

/** Web Mercator tile ranges covering `b` at `zoom`; two ranges when the box crosses the antimeridian. */
export function tileRanges(b: BBox, zoom: number): TileRange[] {
  const n = 2 ** zoom
  const y0 = tileY(b.north, n)
  const y1 = tileY(b.south, n)
  const width = b.east - b.west
  if (width >= 360) return [{ z: zoom, x0: 0, x1: n - 1, y0, y1 }]
  const west = ((((b.west + 180) % 360) + 360) % 360) - 180
  const east = west + width
  if (east <= 180) return [{ z: zoom, x0: tileX(west, n), x1: tileX(east, n), y0, y1 }]
  return [
    { z: zoom, x0: tileX(west, n), x1: n - 1, y0, y1 },
    { z: zoom, x0: 0, x1: tileX(east - 360, n), y0, y1 }
  ]
}

export function countTiles(b: BBox, minZoom: number, maxZoom: number): number {
  let n = 0
  for (let zoom = minZoom; zoom <= maxZoom; zoom++) for (const r of tileRanges(b, zoom)) n += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1)
  return n
}

export function* tilesIn(b: BBox, minZoom: number, maxZoom: number): Generator<[number, number, number]> {
  for (let zoom = minZoom; zoom <= maxZoom; zoom++)
    for (const r of tileRanges(b, zoom)) for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield [zoom, x, y]
}

/** A z/x/y tile set of a pack: `ck://map/…` template with {z}/{x}/{y}, zoom range and typical tile size. */
export interface TileLayer {
  template: string
  minZoom: number
  maxZoom: number
  bytes: (z: number) => number
}

const VECTOR_DEFAULT = 'ck://map/ofm/planet/{v}/{z}/{x}/{y}.pbf'
export const SATELLITE_TILES = 'ck://map/eox/{z}/{y}/{x}.jpg'
export const TERRAIN_TILES = 'ck://map/terrain/{z}/{x}/{y}.png'
/** OpenFreeMap vector tiles stop at z14 (deeper zooms overzoom); 3D buildings start there. */
const VECTOR_MAX_ZOOM = 14
const BUILDINGS_ZOOM = 14
/** Typical sizes (sampled from the upstreams): low-zoom vector tiles are large, EOX JPEGs and terrarium PNGs are steady. */
const vectorBytes = (zoom: number) => (zoom <= 5 ? 300e3 : zoom <= 8 ? 150e3 : zoom <= 11 ? 60e3 : 35e3)
/** Glyph ranges pinned per font: 0–12287 covers Latin, Greek, Cyrillic, Arabic, Hebrew, Indic, Thai and punctuation
 * (CJK ideographs are drawn with a local system font by MapLibre). */
export const GLYPH_RANGES = Array.from({ length: 48 }, (_, i) => `${i * 256}-${i * 256 + 255}`)
const LIBERTY_FONTS = 3
const VECTOR_DOCS_BYTES = 9.5e6

/** Tile sets of a pack; `vectorTemplate` comes from the TileJSON once fetched (the estimate uses a placeholder). */
export function packLayers(a: PackArea, vectorTemplate = VECTOR_DEFAULT): TileLayer[] {
  const out: TileLayer[] = []
  const top = Math.min(a.maxZoom, VECTOR_MAX_ZOOM)
  if (a.base === 'vector') out.push({ template: vectorTemplate, minZoom: a.minZoom, maxZoom: top, bytes: vectorBytes })
  else {
    out.push({ template: SATELLITE_TILES, minZoom: a.minZoom, maxZoom: top, bytes: () => 15e3 })
    if (a.buildings && a.maxZoom >= BUILDINGS_ZOOM) out.push({ template: vectorTemplate, minZoom: BUILDINGS_ZOOM, maxZoom: BUILDINGS_ZOOM, bytes: vectorBytes })
  }
  if (a.terrain) out.push({ template: TERRAIN_TILES, minZoom: a.minZoom, maxZoom: top, bytes: () => 90e3 })
  return out
}

export function estimatePack(a: PackArea): MapPackEstimateDTO {
  let items = 0
  let bytes = 0
  for (const l of packLayers(a)) {
    for (let zoom = l.minZoom; zoom <= l.maxZoom; zoom++) {
      const n = countTiles(a.bbox, zoom, zoom)
      items += n
      bytes += n * l.bytes(zoom)
    }
  }
  if (a.base === 'vector') {
    items += 2 + 4 + LIBERTY_FONTS * GLYPH_RANGES.length // style, TileJSON, sprites, glyphs
    bytes += VECTOR_DOCS_BYTES
  } else if (a.buildings && a.maxZoom >= BUILDINGS_ZOOM) items += 1 // TileJSON
  return { items, bytes: Math.round(bytes), maxItems: MAX_PACK_ITEMS }
}

const tileUrl = (template: string, zoom: number, x: number, y: number) =>
  template.replace('{z}', String(zoom)).replace('{x}', String(x)).replace('{y}', String(y))

/** All tile URLs of the layers, in order. */
export function* layerUrls(bbox: BBox, layers: TileLayer[]): Generator<string> {
  for (const l of layers) for (const [zoom, x, y] of tilesIn(bbox, l.minZoom, l.maxZoom)) yield tileUrl(l.template, zoom, x, y)
}

/** The parts of a MapLibre style a pack needs (URLs already rewritten to ck://map by main). */
const StyleDoc = z.object({
  sprite: z.union([z.string(), z.array(z.object({ url: z.string() }))]).optional(),
  glyphs: z.string().optional(),
  sources: z.record(z.string(), z.object({ type: z.string(), url: z.string().optional() })).default({}),
  layers: z.array(z.object({ layout: z.object({ 'text-font': z.unknown().optional() }).optional() })).default([])
})
type StyleDoc = z.infer<typeof StyleDoc>
const TileJson = z.object({ tiles: z.array(z.string()).min(1) })
const PackManifest = z.object({
  id: z.string(),
  name: z.string(),
  bbox: BBoxSchema,
  minZoom: z.number(),
  maxZoom: z.number(),
  base: z.enum(['vector', 'satellite']),
  terrain: z.boolean(),
  buildings: z.boolean(),
  createdAt: z.number(),
  state: z.enum(['downloading', 'complete', 'partial']),
  total: z.number(),
  done: z.number(),
  failed: z.number(),
  bytes: z.number()
})

const local = (url: string) => url.startsWith('ck://map/')

/** Sprite sheets (1× and 2×, JSON + PNG) and glyph ranges of the font stacks a style's layers use. */
export function styleDocUrls(style: StyleDoc): string[] {
  const out: string[] = []
  const sprites = typeof style.sprite === 'string' ? [style.sprite] : (style.sprite ?? []).map((s) => s.url)
  for (const s of sprites) if (local(s)) out.push(`${s}.json`, `${s}.png`, `${s}@2x.json`, `${s}@2x.png`)
  const glyphs = style.glyphs && local(style.glyphs) ? style.glyphs : null
  if (glyphs) {
    const stacks = new Set<string>()
    for (const l of style.layers) {
      const font = l.layout?.['text-font']
      if (Array.isArray(font) && font.every((f) => typeof f === 'string')) stacks.add(font.join(','))
    }
    for (const s of stacks) for (const r of GLYPH_RANGES) out.push(glyphs.replace('{fontstack}', s).replace('{range}', r))
  }
  return out
}

// ── Job ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ItemResult {
  ok: boolean
  bytes: number
  json?: unknown
}

const STYLE_URL = 'ck://map/ofm/styles/liberty'
const TILEJSON_URL = 'ck://map/ofm/planet'
const BATCH = 48
const JOB = 'map-pack'

interface Active {
  id: string
  job: JobHandle
  deleted: boolean
  finished: Promise<void>
}
let active: Active | null = null

const fetchItems = (id: string, urls: string[], json = false) =>
  core.main.call<ItemResult[]>('main.mapPacks.fetch', { id, urls, json }, { timeoutMs: 10 * 60000 })
const save = (p: MapPackDTO) => core.main.call<void>('main.mapPacks.save', { id: p.id, manifest: p })

async function ensureOnline(): Promise<void> {
  if (await core.main.call<boolean>('main.isOffline', {})) {
    throw new RpcError('UNAVAILABLE', t('core.geo.errors.packsOffline'))
  }
}

export async function listPacks(): Promise<MapPackDTO[]> {
  const raw = await core.main.call<unknown[]>('main.mapPacks.list', {})
  return raw
    .flatMap((m) => {
      const r = PackManifest.safeParse(m)
      if (!r.success) log.warn('map pack manifest invalid', String(r.error))
      return r.success ? [r.data] : []
    })
    .map((p) => (p.state === 'downloading' && active?.id !== p.id ? { ...p, state: 'partial' as const } : p)) // interrupted by a restart
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** Documents first (style → TileJSON → sprites/glyphs), then the tile layers derived from them. */
async function planDocs(p: MapPackDTO): Promise<{ docs: ItemResult[]; layers: TileLayer[] }> {
  const needVector = p.base === 'vector' || (p.buildings && p.maxZoom >= BUILDINGS_ZOOM)
  if (!needVector) return { docs: [], layers: packLayers(p) }
  const docs: ItemResult[] = []
  let tileJsonUrl = TILEJSON_URL
  if (p.base === 'vector') {
    const [doc] = await fetchItems(p.id, [STYLE_URL], true)
    docs.push(doc)
    const style = StyleDoc.safeParse(doc.json)
    if (!doc.ok || !style.success) throw new Error('map style unavailable')
    tileJsonUrl = Object.values(style.data.sources).find((s) => s.type === 'vector' && s.url && local(s.url))?.url ?? TILEJSON_URL
    docs.push(...(await fetchItems(p.id, styleDocUrls(style.data))))
  }
  const [tj] = await fetchItems(p.id, [tileJsonUrl], true)
  docs.push(tj)
  const tiles = TileJson.safeParse(tj.json)
  if (!tj.ok || !tiles.success || !local(tiles.data.tiles[0])) throw new Error('vector tile source unavailable')
  return { docs, layers: packLayers(p, tiles.data.tiles[0]) }
}

async function run(p: MapPackDTO, a: Active): Promise<void> {
  const { job } = a
  const started = Date.now()
  let lastSave = 0
  // One manifest write at a time; `finally` waits for the last so a delete can't be undone by a late write recreating the folder.
  let saving: Promise<void> = Promise.resolve()
  const progress = (force = false) => {
    const sec = (Date.now() - started) / 1000
    const rate = sec > 1 ? p.done / sec : 0
    job.update({ done: p.done, total: p.total, failed: p.failed, rate, etaSec: rate > 0.01 ? Math.round((p.total - p.done) / rate) : null })
    if (force || Date.now() - lastSave > 2000) {
      lastSave = Date.now()
      saving = saving.then(() => (a.deleted ? undefined : save(p))).catch((err: unknown) => log.warn('map pack manifest save failed', String(err)))
      core.emit('geo.packs.changed', {})
    }
  }
  let error: string | null = null
  try {
    p.done = 0
    p.failed = 0
    p.bytes = 0
    progress(true)
    const { docs, layers } = await planDocs(p)
    p.total = docs.length + layers.reduce((n, l) => n + countTiles(p.bbox, l.minZoom, l.maxZoom), 0)
    for (const d of docs) {
      p.done++
      if (d.ok) p.bytes += d.bytes
      else p.failed++
    }
    let batch: string[] = []
    const flush = async () => {
      await job.checkpoint()
      for (const r of await fetchItems(p.id, batch)) {
        p.done++
        if (r.ok) p.bytes += r.bytes
        else p.failed++
      }
      batch = []
      progress()
    }
    for (const url of layerUrls(p.bbox, layers)) {
      batch.push(url)
      if (batch.length >= BATCH) await flush()
    }
    if (batch.length) await flush()
  } catch (err) {
    if (!(err instanceof JobCancelled)) {
      error = err instanceof Error ? err.message : String(err)
      log.warn('map pack download stopped', { id: p.id, err: error })
    }
  } finally {
    const cancelled = job.cancelled
    p.state = !cancelled && !error && p.failed === 0 && p.done >= p.total ? 'complete' : 'partial'
    await saving
    if (!a.deleted) {
      await save(p).catch((err: unknown) => log.warn('map pack manifest save failed', String(err)))
      const name = p.name
      const message =
        p.state === 'complete'
          ? t('core.geo.packs.downloaded', { name })
          : cancelled
            ? t('core.geo.packs.cancelled', { name })
            : t('core.geo.packs.incomplete', { name, reason: error ?? t('core.geo.packs.itemsFailed', { count: p.failed }) })
      core.emit('toast', { message, kind: p.state === 'complete' ? 'success' : cancelled ? 'info' : 'error' })
    }
    // Only now: until here deletePack must wait for `finished` (a manifest write is still possible), and needs the job to cancel.
    job.end()
    active = null
    core.emit('geo.packs.changed', {})
  }
}

function launch(p: MapPackDTO): MapPackDTO {
  const { promise, resolve } = Promise.withResolvers<void>()
  const job = startJob(JOB, { label: t('core.geo.jobs.downloadPack', { name: p.name }), total: p.total })
  const a: Active = { id: p.id, job, deleted: false, finished: promise }
  active = a
  void run(p, a).finally(resolve)
  return p
}

function checkArea(a: PackArea): MapPackEstimateDTO {
  if (a.minZoom > a.maxZoom) throw new RpcError('VALIDATION', t('core.geo.errors.zoomRange'))
  if (a.bbox.north <= a.bbox.south || a.bbox.east <= a.bbox.west) throw new RpcError('VALIDATION', t('core.geo.errors.emptyArea'))
  const est = estimatePack(a)
  if (est.items > MAX_PACK_ITEMS) throw new RpcError('VALIDATION', t('core.geo.errors.areaTooLarge'))
  return est
}

export async function startPack(a: PackArea & { name: string }): Promise<MapPackDTO> {
  const est = checkArea(a)
  await ensureOnline()
  if (active) throw new RpcError('CONFLICT', t('core.geo.errors.packBusy'))
  const p: MapPackDTO = {
    id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`,
    name: a.name,
    bbox: a.bbox,
    minZoom: a.minZoom,
    maxZoom: a.maxZoom,
    base: a.base,
    terrain: a.terrain,
    buildings: a.buildings,
    createdAt: Date.now(),
    state: 'downloading',
    total: est.items,
    done: 0,
    failed: 0,
    bytes: 0
  }
  await save(p)
  return launch(p)
}

export async function resumePack(id: string): Promise<MapPackDTO> {
  const p = (await listPacks()).find((x) => x.id === id)
  if (!p) throw new RpcError('NOT_FOUND', t('core.geo.errors.packNotFound'))
  await ensureOnline()
  if (active) throw new RpcError('CONFLICT', t('core.geo.errors.packBusy'))
  return launch({ ...p, state: 'downloading' })
}

export function cancelPack(id: string): void {
  if (active?.id === id) cancelJob(JOB)
}

export async function deletePack(id: string): Promise<void> {
  const a = active
  if (a?.id === id) {
    a.deleted = true
    cancelJob(JOB)
    await a.finished
  }
  await core.main.call<void>('main.mapPacks.delete', { id })
  core.emit('geo.packs.changed', {})
}
