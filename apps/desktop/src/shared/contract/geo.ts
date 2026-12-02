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
  /** A landmark (park, mountain, historic site …) rather than a settlement. */
  landmark?: boolean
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

/** Why a photo got no position from the track logs (GEO-09). */
export type GpxMissReason = 'noTime' | 'beforeTrack' | 'afterTrack' | 'gap' | 'hasLocation' | 'manual'
export const GPX_MISS_REASONS: readonly GpxMissReason[] = ['beforeTrack', 'afterTrack', 'gap', 'noTime', 'hasLocation', 'manual']
/** Matches at least this many apply as a job-center job (pause/cancel, progress). */
export const GPX_JOB_MIN = 200

export interface GpxFileDTO {
  name: string
  /** Points with coordinates / with a valid time. */
  points: number
  timed: number
  segments: number
  /** UTC ms of the first / last timed point. */
  start: number | null
  end: number | null
  /** Why the file was not used (not GPX, unreadable, too large). */
  error: string | null
}

/** Track logs loaded for geotagging; kept in Core under `id` until closed. */
export interface GpxTrackDTO {
  id: string
  files: GpxFileDTO[]
  /** Timed points used for matching. */
  timed: number
  start: number | null
  end: number | null
  /** Decimated polylines ([lon, lat] per point) for drawing the track. */
  lines: [number, number][][]
  /** [west, south, east, north] of all points. */
  bounds: [number, number, number, number] | null
}

export const GpxOptionsSchema = z
  .object({
    /** Camera clock zone for photos without a stored offset: IANA name or `UTC±hh:mm`. */
    zone: z.string().min(1).max(64),
    /** Use the photo's own UTC offset (EXIF OffsetTime…) when it has one. */
    useEmbeddedOffset: z.boolean().default(true),
    /** Added to the camera clock (positive: the camera was behind the GPS time). At most ±7 days. */
    clockOffsetSec: z.number().int().min(-604800).max(604800).default(0),
    /** Largest time between trackpoints to interpolate across, and from a photo to the nearest point. */
    maxGapSec: z.number().int().min(1).max(86400).default(300),
    /** Replace camera / earlier GPX locations (skipped by default). */
    replaceExisting: z.boolean().default(false),
    /** With `replaceExisting`: locations set by hand too. */
    replaceManual: z.boolean().default(false)
  })
  .strict()
export type GpxOptions = z.infer<typeof GpxOptionsSchema>

export interface GpxPreviewDTO {
  total: number
  matched: number
  /** Of `matched`: positions between two trackpoints. */
  interpolated: number
  unmatched: Record<GpxMissReason, number>
  /** Matched positions for the map (capped). */
  points: { photoId: number; lat: number; lon: number }[]
  /** Unmatched photos, earliest first (capped); `local` is the camera's wall-clock time (ms as if UTC). */
  misses: { photoId: number; name: string; local: number | null; reason: GpxMissReason }[]
  /** UTC range of the photo times after zone and clock offset, to compare with the track. */
  photoStart: number | null
  photoEnd: number | null
}

const GpxTrackId = z.string().regex(/^g[a-f0-9]{16}$/)
const gpxRun = { trackId: GpxTrackId, selection: SelectionSchema, options: GpxOptionsSchema }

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
  'geo.packs.delete': def<void>()(z.object({ id: PackId }).strict()),
  /** Read GPX files picked with `dialog.openFiles` (tokens); with `trackId`, add them to that loaded set. */
  'geo.gpx.load': def<GpxTrackDTO>()(z.object({ tokens: z.array(z.string().min(1).max(64)).min(1).max(100), trackId: GpxTrackId.optional() }).strict()),
  /** What applying would do: matched / unmatched counts with reasons, positions for the map. */
  'geo.gpx.preview': def<GpxPreviewDTO>()(z.object(gpxRun).strict()),
  /** Write the matched positions (source 'gpx', XMP GPS sync, one undo step; job center for large selections). */
  'geo.gpx.apply': def<{ count: number; cancelled: boolean }>()(z.object(gpxRun).strict()),
  /** Forget a loaded track set. */
  'geo.gpx.close': def<void>()(z.object({ trackId: GpxTrackId }).strict())
}
