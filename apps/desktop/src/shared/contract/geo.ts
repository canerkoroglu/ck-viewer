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
  'geo.status': def<GeoStatusDTO>()(z.object({}).strict())
}
