/** DTOs shared by renderer, core, and utility processes. Pure types: no runtime imports. */

export type MediaType = 'image' | 'raw' | 'video'
export type ColorLabel = 'red' | 'yellow' | 'green' | 'blue' | 'purple'
export type Flag = 'pick' | 'reject'
export type WritePolicy = 'catalog' | 'sidecar' | 'embedded'

/** One grid tile. Kept small: a window of 300 tiles is ~20 KB. */
export interface TileDTO {
  id: number
  w: number | null
  h: number | null
  rating: number
  label: ColorLabel | null
  flag: Flag | null
  fav: boolean
  hidden: boolean
  mt: MediaType
  fmt: string
  /** ThumbHash (base64) placeholder, decoded in the renderer. */
  th: string | null
  /** Dominant colour 0xRRGGBB fallback placeholder. */
  rgb: number | null
  /** Thumbnail version: changes when a better thumbnail exists (cache-busting `?v=`). */
  tv: number
  /** Original unavailable (offline root or missing file). */
  off: boolean
  dur: number | null
  taken: number | null
  name: string
  /** Optional ranking score for similarity / semantic results. */
  score?: number
  /** Live Photo (still with a paired motion file → ck://live/<id>). Filled from photos.has_live by the tile query. */
  live?: boolean
  /** Stack (RAW+JPEG pair, burst, manual) this photo belongs to. */
  stackId?: number
  /** Members of the stack that match the query (shown when expanded). Set on the stack's head tile. */
  stackCount?: number
  stackKind?: StackKind
  /** This tile represents its stack in the query (cover, or first matching member when the cover is filtered out). */
  stackHead?: boolean
  /** Member of a stack expanded inline in a collapsed query (tinted). */
  stackOpen?: boolean
  /** Suggested best shot of its burst, with why (core/stacks/best.ts). Absent on every other photo. */
  best?: BestReason[]
  /** Custom label names (RATE-05). */
  cl?: string[]
}

export type StackKind = 'raw_jpeg' | 'burst' | 'manual'

/**
 * Why a frame is the suggested best shot of its burst: it leads the burst on that signal (core/stacks/best.ts);
 * `overall` = no single signal decided it (best balance).
 */
export type BestReason = 'sharpest' | 'eyesOpen' | 'faceQuality' | 'exposure' | 'steady' | 'overall'

export interface RootDTO {
  id: number
  path: string
  name: string
  status: 'online' | 'offline' | 'relocating' | 'removed'
  watch: boolean
  facesEnabled: boolean
  photoCount: number
  lastScanAt: number | null
  /** CK Viewer never writes here (e.g. the originals of an Apple Photos library): no sidecars, renames, moves or trash. */
  readOnly?: boolean
}

export interface FolderDTO {
  id: number
  rootId: number
  parentId: number | null
  name: string
  relPath: string
  photoCount: number
  hasChildren: boolean
}

export interface PhotoFileDTO {
  path: string
  name: string
  ext: string
  size: number
  mtime: number
  status: 'present' | 'missing' | 'unreadable' | 'trashed'
  sidecar: string | null
}

export interface ExifDTO {
  make: string | null
  model: string | null
  lens: string | null
  exposure: number | null
  fNumber: number | null
  iso: number | null
  focal: number | null
  focal35: number | null
  flash: number | null
  bias: number | null
  software: string | null
  colorSpace: string | null
  /** Embedded/sidecar values as read from the file (the editable catalog values are PhotoDetailDTO.creator/copyright). */
  creator: string | null
  copyright: string | null
  serial: string | null
  metering: string | null
  whiteBalance: string | null
  bitDepth: number | null
  headline: string | null
  iptcCity: string | null
  iptcState: string | null
  iptcCountry: string | null
}

export interface LocationDTO {
  lat: number
  lon: number
  alt: number | null
  source: string
  country: string | null
  countryCode: string | null
  admin1: string | null
  city: string | null
  /** District / county. */
  admin2: string | null
  /** The landmark the photo was taken at (historic site, park, mountain, lake …), when there is one. */
  landmark: string | null
}

export interface PhotoTagDTO {
  id: number
  path: string
  name: string
  status: 'accepted' | 'suggested' | 'rejected'
  source: string
  confidence: number | null
  /** AI provenance (AI-08): producing model id + version, null for manual/imported tags. */
  modelId: string | null
  modelVersion: string | null
  createdAt: number
}

export interface FaceDTO {
  id: number
  photoId: number
  x: number
  y: number
  w: number
  h: number
  personId: number | null
  personName: string | null
  suggestedPersonId: number | null
  suggestedPersonName: string | null
  assignment: 'none' | 'suggested' | 'auto' | 'confirmed' | 'ignored'
  score: number | null
  quality: number | null
  sharpness: number | null
  source: 'detector' | 'manual' | 'xmp_mwg'
  clusterId: number | null
}

export interface PhotoDetailDTO {
  id: number
  uuid: string
  mt: MediaType
  fmt: string
  w: number | null
  h: number | null
  orientation: number | null
  /** User rotation (clockwise degrees, catalog-only; Photo › Rotate) on top of `orientation`. */
  rotation: number
  durationMs: number | null
  taken: number | null
  takenOffsetMin: number | null
  takenSource: string | null
  importedAt: number
  rating: number
  label: ColorLabel | null
  flag: Flag | null
  fav: boolean
  hidden: boolean
  title: string | null
  caption: string | null
  /** User-editable creator / copyright (META-04), written to XMP dc:creator / dc:rights. */
  creator: string | null
  copyright: string | null
  blur: number | null
  faceCount: number | null
  file: PhotoFileDTO | null
  exif: ExifDTO | null
  location: LocationDTO | null
  tags: PhotoTagDTO[]
  faces: FaceDTO[]
  albums: { id: number; name: string }[]
  eventId: number | null
  eventTitle: string | null
  dupGroupId: number | null
  xmpState: 'none' | 'synced' | 'pending' | 'conflict'
  /** Viewer can load ck://original directly (browser-native format, small enough). */
  nativeViewable: boolean
  tv: number
  off: boolean
  /**
   * Which URL gives 100 % pixels: 'original' = ck://original (browser-native), 'full' = ck://full (full-resolution
   * decode, RAW from sensor data; capped at 16384 px, see fullCapped), 'preview' = only ck://preview exists
   * (RAW camera unsupported → embedded preview, or videos).
   */
  fullRes: 'original' | 'full' | 'preview'
  /** ck://full is downscaled because an edge exceeds 16384 px. */
  fullCapped: boolean
  /** Live Photo: ck://live/<id> streams the motion part. */
  live: boolean
  /** Videos: ck://media/<id> plays the original ('native') or an H.264 proxy ('proxy'); null for stills/unknown. */
  playable: 'native' | 'proxy' | 'unsupported' | null
  /** Animated GIF/WebP/HEICS (frameCount > 1). */
  animated: boolean
  /** How the pixels were decoded ('raw' = full sensor decode, 'embedded'/'exiftool' = camera preview), null = not yet. */
  decoder: string | null
  video: { codec: string | null; audioCodec: string | null; fps: number | null; hasAudio: boolean | null; hdr: boolean } | null
}

export interface JobDTO {
  kind: string
  label: string
  done: number
  total: number
  failed: number
  /** items per second (EWMA) */
  rate: number
  etaSec: number | null
  /** paused: by the user (persists across restarts) · waiting: held back by Performance settings (`hold`) · cancelling: stopping after the current item. */
  state: 'running' | 'paused' | 'waiting' | 'cancelling'
  /** Why a background job is waiting: on battery power, or the Mac is in use while "Only when idle" is on. */
  hold: 'battery' | 'active' | null
  pausable: boolean
  cancellable: boolean
}

/** State of a playable copy for ck://media/<id> or ck://live/<id>. */
export interface ProxyStatusDTO {
  /** native: original plays as-is · ready: proxy cached · transcoding: in progress · idle: proxy needed, not started. */
  state: 'native' | 'ready' | 'transcoding' | 'failed' | 'unsupported' | 'idle'
  /** 0–1 while transcoding. */
  progress: number | null
  error: string | null
}

export interface CoreStatusDTO {
  ready: boolean
  photoCount: number
  offline: boolean
  facesEnabled: boolean
  firstRun: boolean
}

/** Selection is resolved server-side; renderer never needs to materialise 100k ids. */
export interface SelectionDTO {
  queryId?: string
  all?: boolean
  include: number[]
  exclude?: number[]
}
