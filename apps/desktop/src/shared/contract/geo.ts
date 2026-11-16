import { z } from 'zod'
import { def } from './def'
import { SelectionSchema } from './common'
import { QuerySpecSchema } from '../query'
import type { TileDTO } from '../types'

/** Map clusters, places tree, reverse geocoding, location edits. */

export interface PlaceDTO {
  /** GeoNames id. */
  id: number
  name: string
  admin1: string | null
  country: string
  cc: string
  lat: number
  lon: number
  population: number
}

/** A map marker: either a cluster (clusterId set) or a single photo. */
export interface MapItemDTO {
  lat: number
  lon: number
  count: number
  /** Representative photo (best rated / favourite) for thumbnail markers. */
  photoId: number
  tv: number
  clusterId: number | null
  /** Zoom at which the cluster splits (click → fly there). */
  expandZoom: number | null
}

export interface ClustersDTO {
  items: MapItemDTO[]
  /** Geotagged photos matching the spec. */
  total: number
  /** Photos matching the spec without a location. */
  noGps: number
  /** [west, south, east, north] of all geotagged photos in the spec. */
  bounds: [number, number, number, number] | null
}

export interface AreaPhotosDTO {
  total: number
  tiles: TileDTO[]
}

export interface PlaceTreeCity {
  city: string
  count: number
}
export interface PlaceTreeRegion {
  admin1: string | null
  count: number
  cities: PlaceTreeCity[]
}
export interface PlaceTreeCountry {
  cc: string
  name: string
  count: number
  regions: PlaceTreeRegion[]
}

export interface GeoStatusDTO {
  /** Offline GeoNames dataset available. */
  geonames: boolean
  attribution: string
  home: { lat: number; lon: number; label: string | null; source: 'setting' | 'library' | 'timezone' } | null
  ungeocoded: number
}

export const BBoxSchema = z
  .object({
    west: z.number().min(-540).max(540),
    south: z.number().min(-90).max(90),
    east: z.number().min(-540).max(540),
    north: z.number().min(-90).max(90)
  })
  .strict()
export type BBox = z.infer<typeof BBoxSchema>

const Lat = z.number().min(-90).max(90)
const Lon = z.number().min(-180).max(180)

/** Online place search result (GEO-08, opt-in): always shown labeled as online, with its provider. */
export interface OnlinePlaceDTO {
  /** Provider-scoped id (e.g. `photon:N123`). */
  id: string
  name: string
  /** Region / country line. */
  detail: string
  lat: number
  lon: number
  provider: 'photon' | 'nominatim'
}

export type MapPackBase = 'vector' | 'satellite'

/** Offline area pack (GEO-07): tiles of an area and zoom range pinned outside the map cache (no expiry, no eviction). */
export interface MapPackDTO {
  id: string
  name: string
  bbox: BBox
  minZoom: number
  maxZoom: number
  base: MapPackBase
  terrain: boolean
  buildings: boolean
  createdAt: number
  /** `downloading` only while this session downloads it; `partial` = interrupted, cancelled or some items failed. */
  state: 'downloading' | 'complete' | 'partial'
  /** Resources in the pack (tiles + style documents, sprites, glyphs). */
  total: number
  done: number
  failed: number
  bytes: number
}

export interface MapPackEstimateDTO {
  /** Resources to download (tiles + style documents). */
  items: number
  /** Approximate download/disk size. */
  bytes: number
  /** Upper limit of items per pack. */
  maxItems: number
}

/** Deepest zoom an offline area pack downloads (vector tiles overzoom beyond it). */
export const PACK_MAX_ZOOM = 14

const packArea = {
  bbox: BBoxSchema,
  minZoom: z.number().int().min(0).max(PACK_MAX_ZOOM),
  maxZoom: z.number().int().min(0).max(PACK_MAX_ZOOM),
  base: z.enum(['vector', 'satellite']),
  terrain: z.boolean(),
  buildings: z.boolean()
}
const PackId = z.string().regex(/^p[a-z0-9]{4,24}$/)

export const geoMethods = {
  /** Clustered markers for the current spec (source + filters + search) within a viewport. */
  'geo.clusters': def<ClustersDTO>()(z.object({ spec: QuerySpecSchema, bbox: BBoxSchema, zoom: z.number().min(0).max(24) }).strict()),
  /** Geotagged photos of the spec inside an area, newest first. */
  'geo.areaPhotos': def<AreaPhotosDTO>()(
    z
      .object({ spec: QuerySpecSchema, bbox: BBoxSchema, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(1000).default(200) })
      .strict()
  ),
  /** Photos of the spec without a location (drag them onto the map to assign one). */
  'geo.noLocation': def<AreaPhotosDTO>()(
    z.object({ spec: QuerySpecSchema, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(1000).default(200) }).strict()
  ),
  /** Places tree Country → Region → City with counts (visible photos). */
  'geo.places': def<PlaceTreeCountry[]>()(z.object({}).strict()),
  /** Offline place search (GeoNames). */
  'geo.search': def<PlaceDTO[]>()(z.object({ text: z.string().min(1).max(200), limit: z.number().int().min(1).max(100).default(20) }).strict()),
  'geo.reverse': def<PlaceDTO | null>()(z.object({ lat: Lat, lon: Lon }).strict()),
  /** Assign a manual location (undoable; triggers XMP GPS sync). */
  'geo.setLocation': def<{ count: number; place: PlaceDTO | null }>()(
    z.object({ selection: SelectionSchema, lat: Lat, lon: Lon, alt: z.number().nullable().optional() }).strict()
  ),
  /** Remove the location of the selected photos (undoable). */
  'geo.clearLocation': def<number>()(z.object({ selection: SelectionSchema }).strict()),
  /** Restore the camera/EXIF location replaced by a manual edit (undoable). */
  'geo.revertLocation': def<number>()(z.object({ selection: SelectionSchema }).strict()),
  'geo.status': def<GeoStatusDTO>()(z.object({}).strict()),
  /** Online place search via the provider chosen in Settings (off by default; refused when disabled or offline). */
  'geo.searchOnline': def<OnlinePlaceDTO[]>()(z.object({ text: z.string().min(2).max(200), limit: z.number().int().min(1).max(20).default(8) }).strict()),
  /** Offline area packs, newest first. */
  'geo.packs.list': def<MapPackDTO[]>()(z.object({}).strict()),
  /** Size estimate of a pack before downloading it. */
  'geo.packs.estimate': def<MapPackEstimateDTO>()(z.object(packArea).strict()),
  /** Start downloading a pack (job center shows progress; refused while offline). */
  'geo.packs.download': def<MapPackDTO>()(z.object({ ...packArea, name: z.string().trim().min(1).max(120) }).strict()),
  /** Download the missing resources of an interrupted pack. */
  'geo.packs.resume': def<MapPackDTO>()(z.object({ id: PackId }).strict()),
  'geo.packs.cancel': def<void>()(z.object({ id: PackId }).strict()),
  'geo.packs.delete': def<void>()(z.object({ id: PackId }).strict())
}
