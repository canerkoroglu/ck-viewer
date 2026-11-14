import Supercluster from 'supercluster'
import { and, type QuerySpec } from '@shared/query'
import type { BBox, ClustersDTO, MapItemDTO } from '@shared/contract/geo'
import { core } from '../ctx'
import { closeQuery, idsOf, openQuery } from '../query'

/**
 * Map photo layer: per-spec Supercluster index over geotagged photos. The spec (source + filters + search)
 * is resolved once through the query engine, so the map always shows exactly what the grid shows.
 * Indexes are cached per spec and rebuilt lazily when locations/user state change (throttled during imports).
 */

interface PointProps {
  id: number
  tv: number
  score: number
}
interface ClusterProps {
  cover: number
  tv: number
  score: number
}

interface Index {
  key: string
  rev: number
  builtAt: number
  sc: Supercluster<PointProps, ClusterProps>
  /** Parallel arrays (sorted newest first) for area queries. */
  ids: Int32Array
  lat: Float64Array
  lon: Float64Array
  noGps: number
  bounds: ClustersDTO['bounds']
}

let rev = 0
/** Bump after anything that may change locations or which photos a spec matches. */
export function invalidateMapIndex(): void {
  rev++
}

const MAX_CACHED = 4
const REBUILD_THROTTLE_MS = 4000
const cache = new Map<string, Index>()
const building = new Map<string, Promise<Index>>()

interface PointRow {
  id: number
  lat: number
  lon: number
  thumb_rev: number
  rating: number
  favorite: number
  taken_local: number | null
}

async function matchIds(spec: QuerySpec, gps: boolean, signal: AbortSignal): Promise<number[]> {
  const gpsRule = { field: 'has_gps', cmp: '=', value: gps } as const
  const r = await openQuery({ ...spec, sort: undefined, rules: spec.rules ? and(spec.rules, gpsRule) : gpsRule }, signal)
  try {
    return idsOf(r.queryId)
  } finally {
    closeQuery(r.queryId)
  }
}

async function build(spec: QuerySpec, key: string, signal: AbortSignal): Promise<Index> {
  const at = rev
  const ids = await matchIds(spec, true, signal)
  const noGps = (await matchIds(spec, false, signal)).length
  const rows = core.sql
    .q(
      `SELECT p.id, l.lat, l.lon, p.thumb_rev, p.rating, p.favorite, p.taken_local FROM photos p JOIN photo_location l ON l.photo_id = p.id
       WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY p.taken_local DESC, p.id DESC`
    )
    .all(JSON.stringify(ids)) as PointRow[]
  let w = 180
  let s = 90
  let e = -180
  let n = -90
  const n0 = rows.length
  const out: Index = {
    key,
    rev: at,
    builtAt: Date.now(),
    sc: new Supercluster<PointProps, ClusterProps>({
      radius: 56,
      maxZoom: 17,
      map: (p) => ({ cover: p.id, tv: p.tv, score: p.score }),
      reduce: (acc, p) => {
        if (p.score > acc.score) {
          acc.cover = p.cover
          acc.tv = p.tv
          acc.score = p.score
        }
      }
    }),
    ids: new Int32Array(n0),
    lat: new Float64Array(n0),
    lon: new Float64Array(n0),
    noGps,
    bounds: null
  }
  const features = rows.map((r, i) => {
    out.ids[i] = r.id
    out.lat[i] = r.lat
    out.lon[i] = r.lon
    if (r.lon < w) w = r.lon
    if (r.lon > e) e = r.lon
    if (r.lat < s) s = r.lat
    if (r.lat > n) n = r.lat
    // Favourites, then rating, then recency decide which thumbnail represents a cluster.
    const score = (r.favorite ? 10 : 0) + r.rating + (r.taken_local ? r.taken_local / 1e14 : 0)
    return {
      type: 'Feature' as const,
      properties: { id: r.id, tv: r.thumb_rev, score },
      geometry: { type: 'Point' as const, coordinates: [r.lon, r.lat] }
    }
  })
  out.sc.load(features)
  out.bounds = n0 ? [w, s, e, n] : null
  return out
}

/** Cached index for a spec; serves a slightly stale index while rebuilding is throttled. */
export async function indexFor(spec: QuerySpec, signal: AbortSignal): Promise<Index> {
  const key = JSON.stringify({ ...spec, sort: undefined })
  const cur = cache.get(key)
  if (cur && (cur.rev === rev || Date.now() - cur.builtAt < REBUILD_THROTTLE_MS)) return cur
  let p = building.get(key)
  if (!p) {
    p = build(spec, key, signal).finally(() => building.delete(key))
    building.set(key, p)
  }
  const idx = await p
  cache.delete(key)
  cache.set(key, idx)
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
  return idx
}

/** Normalise a viewport to Supercluster's [west, south, east, north] in −180…180 (west > east = crosses the antimeridian). */
export function normBBox(b: BBox): [number, number, number, number] {
  if (b.east - b.west >= 360) return [-180, b.south, 180, b.north]
  const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180
  return [wrap(b.west), b.south, wrap(b.east), b.north]
}

export async function clusters(spec: QuerySpec, bbox: BBox, zoom: number, signal: AbortSignal): Promise<ClustersDTO> {
  const idx = await indexFor(spec, signal)
  const z = Math.max(0, Math.min(20, Math.floor(zoom)))
  const items: MapItemDTO[] = idx.sc.getClusters(normBBox(bbox), z).map((f) => {
    const [lon, lat] = f.geometry.coordinates
    const p = f.properties
    if ('cluster' in p && p.cluster) {
      return { lat, lon, count: p.point_count, photoId: p.cover, tv: p.tv, clusterId: p.cluster_id, expandZoom: idx.sc.getClusterExpansionZoom(p.cluster_id) }
    }
    const pt = p as PointProps
    return { lat, lon, count: 1, photoId: pt.id, tv: pt.tv, clusterId: null, expandZoom: null }
  })
  return { items, total: idx.ids.length, noGps: idx.noGps, bounds: idx.bounds }
}

/** Ids inside an area, newest first. */
export async function areaIds(spec: QuerySpec, bbox: BBox, signal: AbortSignal): Promise<number[]> {
  const idx = await indexFor(spec, signal)
  const [w, s, e, n] = normBBox(bbox)
  const out: number[] = []
  const crosses = w > e
  for (let i = 0; i < idx.ids.length; i++) {
    const la = idx.lat[i]
    const lo = idx.lon[i]
    if (la < s || la > n) continue
    if (crosses ? lo < w && lo > e : lo < w || lo > e) continue
    out.push(idx.ids[i])
  }
  return out
}

/** Photos of the spec without a location, newest first. */
export async function noLocationIds(spec: QuerySpec, signal: AbortSignal): Promise<number[]> {
  const ids = await matchIds(spec, false, signal)
  if (!ids.length) return ids
  return (
    core.sql.q('SELECT id FROM photos WHERE id IN (SELECT value FROM json_each(?)) ORDER BY taken_local DESC, id DESC').all(JSON.stringify(ids)) as {
      id: number
    }[]
  ).map((r) => r.id)
}
