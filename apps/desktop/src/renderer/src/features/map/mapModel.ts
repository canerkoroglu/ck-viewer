import type { BBox, MapItemDTO } from '@shared/contract/geo'
import { isLeaf, type RuleLeaf, type RuleNode } from '@shared/query'

/** Pure geometry and decisions of the map view (no DOM, no MapLibre runtime; unit-tested). */

export const WORLD: BBox = { west: -180, south: -90, east: 180, north: 90 }
/** From this zoom on, markers are photo thumbnails instead of count circles. */
export const THUMB_ZOOM = 11
export const STRIP_LIMIT = 300

export interface Camera {
  key: string
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}

export interface Focus {
  lat: number
  lon: number
  zoom: number
  photoId: number | null
}

/** "Show on Map" target from the nav params (`{focus: {lat, lon, zoom?}, photoId?}`). */
export function focusOf(params: Record<string, unknown> | undefined): Focus | null {
  const f = params?.focus
  if (!f || typeof f !== 'object' || !('lat' in f) || !('lon' in f) || typeof f.lat !== 'number' || typeof f.lon !== 'number') return null
  const zoom = 'zoom' in f && typeof f.zoom === 'number' ? f.zoom : 14
  const photoId = typeof params?.photoId === 'number' ? params.photoId : null
  return { lat: f.lat, lon: f.lon, zoom, photoId }
}

export const abbreviate = (n: number): string => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** Diameter (px) of a count-circle marker. */
export const circleSize = (count: number): number => (count === 1 ? 12 : Math.round(24 + 9 * Math.log10(count)))

/** Identity of a marker: kept across refreshes while its kind, cluster/photo, position and thumbnail version are unchanged. */
export const markerKey = (item: MapItemDTO, thumbs: boolean): string =>
  `${thumbs ? 't' : 'c'}:${item.clusterId !== null ? `c${item.clusterId}:${item.count}` : `p${item.photoId}`}:${item.lat},${item.lon}:${item.tv}`

/** Longitude into [-180, 180). */
export const wrapLon = (x: number): number => ((((x + 180) % 360) + 360) % 360) - 180

/** Query bbox of the visible map: the whole world (the shared {@link WORLD} object) when zoomed out, else clamped to the poles. */
export function viewBounds(zoom: number, b: BBox): BBox {
  if (zoom < 2.5) return WORLD
  return { west: b.west, south: Math.max(-90, b.south), east: b.east, north: Math.min(90, b.north) }
}

export type MarkerClick = { kind: 'expand'; zoom: number } | { kind: 'area'; bbox: BBox } | { kind: 'open' }

/** Clicking a marker: zoom into an expandable cluster, list an unexpandable one in the strip, open a single photo. */
export function markerClick(item: MapItemDTO, zoom: number): MarkerClick {
  if (item.clusterId !== null && item.expandZoom !== null && item.expandZoom <= 19 && zoom < item.expandZoom)
    return { kind: 'expand', zoom: Math.min(19, item.expandZoom + 0.3) }
  if (item.count > 1) {
    const d = 0.0008
    return { kind: 'area', bbox: { west: item.lon - d, south: item.lat - d, east: item.lon + d, north: item.lat + d } }
  }
  return { kind: 'open' }
}

export interface DragRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** A Shift-drag smaller than this (px) in either direction is a click, not an area. */
export const isTinyDrag = (r: DragRect): boolean => Math.abs(r.x1 - r.x0) < 6 || Math.abs(r.y1 - r.y0) < 6

/** BBox spanned by two geographic corners (any order). */
export const bboxOf = (a: { lng: number; lat: number }, b: { lng: number; lat: number }): BBox => ({
  west: Math.min(a.lng, b.lng),
  east: Math.max(a.lng, b.lng),
  south: Math.min(a.lat, b.lat),
  north: Math.max(a.lat, b.lat)
})

export type StripTab = 'area' | 'nogps'

/** Rule narrowing the grid to the strip's photos: no location, any location (whole world) or the bbox. */
export function stripRule(tab: StripTab, bbox: BBox): RuleNode {
  if (tab === 'nogps') return { field: 'has_gps', cmp: '=', value: false }
  if (bbox.east - bbox.west >= 360) return { field: 'has_gps', cmp: '=', value: true }
  return { field: 'bbox', cmp: 'in', value: [bbox.south, wrapLon(bbox.west), bbox.north, wrapLon(bbox.east)] }
}

// Live area filter (GEO-02): the map's selected area is a top-level `bbox` leaf of the grid filters. -----------

const isAreaLeaf = (n: RuleNode): n is RuleLeaf => isLeaf(n) && n.field === 'bbox'

/** `bbox` leaf for an area; boxes spanning the whole globe keep every longitude. */
export function areaLeaf(b: BBox): RuleLeaf {
  if (b.east - b.west >= 360) return { field: 'bbox', cmp: 'in', value: [b.south, -180, b.north, 180] }
  return { field: 'bbox', cmp: 'in', value: [b.south, wrapLon(b.west), b.north, wrapLon(b.east)] }
}

/** Filters without the area leaf (what the map itself clusters: it shows everything, the area only narrows the grid). */
export function withoutArea(filters: RuleNode | null): RuleNode | null {
  if (!filters || isAreaLeaf(filters)) return null
  if (isLeaf(filters) || filters.op !== 'and' || !filters.rules.some(isAreaLeaf)) return filters
  const rest = filters.rules.filter((r) => !isAreaLeaf(r))
  return rest.length ? { op: 'and', rules: rest } : null
}

/** Filters with `area` as the only area leaf (null area = remove it). */
export function withArea(filters: RuleNode | null, area: BBox | null): RuleNode | null {
  const rest = withoutArea(filters)
  if (!area) return rest
  const leaf = areaLeaf(area)
  if (!rest) return { op: 'and', rules: [leaf] }
  return { op: 'and', rules: !isLeaf(rest) && rest.op === 'and' ? [...rest.rules, leaf] : [rest, leaf] }
}

/** Area of the filters' area leaf (east unwrapped past 180° when the box crosses the antimeridian). */
export function areaOf(filters: RuleNode | null): BBox | null {
  const leaf = !filters ? undefined : isAreaLeaf(filters) ? filters : !isLeaf(filters) && filters.op === 'and' ? filters.rules.find(isAreaLeaf) : undefined
  if (!leaf || !Array.isArray(leaf.value) || leaf.value.length !== 4) return null
  const [south, west, north, east] = leaf.value.map(Number)
  if (![south, west, north, east].every(Number.isFinite)) return null
  return { south, west, north, east: east < west ? east + 360 : east }
}
