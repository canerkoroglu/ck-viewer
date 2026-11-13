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
}

export interface RootDTO {
  id: number
  path: string
  name: string
  status: 'online' | 'offline' | 'relocating' | 'removed'
  watch: boolean
  facesEnabled: boolean
  photoCount: number
  lastScanAt: number | null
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
  creator: string | null
  copyright: string | null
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
}

export interface PhotoTagDTO {
  id: number
  path: string
  name: string
  status: 'accepted' | 'suggested' | 'rejected'
  source: string
  confidence: number | null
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
  state: 'running' | 'paused' | 'idle'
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
