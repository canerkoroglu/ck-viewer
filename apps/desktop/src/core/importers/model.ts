import { posix } from 'node:path'
import type { ColorLabel } from '@shared/types'
import type { ImportKind } from '@shared/contract/importers'

/** Source-neutral representation of a Lightroom / digiKam catalog or Apple Photos library (read once, then matched and applied). */

/** Normalised box (0..1, top-left origin). */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface SourceFace {
  /** Person name (named regions only; unnamed detections are left to CK's own detector). */
  name: string
  /** Normalised box in the source app's display space, i.e. after applying `orientation`. */
  box: Box
  /** EXIF orientation code (1..8) of the space `box` is expressed in. */
  orientation: number
}

export interface SourceImage {
  /** Source-local id (Adobe_images.id_local / Images.id). */
  id: number
  /** Absolute path as recorded by the source app. */
  path: string
  /** File name incl. extension. */
  name: string
  size: number | null
  /** Capture time as wall-clock-as-UTC ms (same convention as photos.taken_local). */
  taken: number | null
  /** Pixel dimensions (orientation-agnostic: compared as an unordered pair). */
  dims: [number, number] | null
  /** 1..5; null = no rating. */
  rating: number | null
  label: ColorLabel | null
  /** Source label name that has no CK equivalent (reported, not applied). */
  unmappedLabel: string | null
  flag: 'pick' | 'reject' | null
  title: string | null
  caption: string | null
  /** Directly applied, non-person keyword ids. */
  keywords: number[]
  faces: SourceFace[]
  /** Apple Photos: favorite / hidden (only `true` is applied: an import never clears them). */
  favorite?: boolean
  hidden?: boolean
  /** GPS position (WGS84 degrees); applied only to photos without a location. */
  location?: { lat: number; lon: number } | null
  /** The original file is not on disk (Apple Photos "Optimize Mac Storage"): reported as not downloaded when unmatched. */
  missingOriginal?: boolean
  /** Name shown to the user when it differs from `name` (Apple Photos stores originals under UUID file names). */
  displayName?: string
}

export interface SourceKeyword {
  id: number
  parent: number | null
  name: string
}

export interface SourceCollection {
  id: number
  parent: number | null
  name: string
  kind: 'album' | 'folder'
  /** Image ids in collection order. */
  images: number[]
}

export interface SourceCatalog {
  kind: ImportKind
  path: string
  images: SourceImage[]
  keywords: Map<number, SourceKeyword>
  collections: SourceCollection[]
  notes: string[]
}

/** Path key used for matching: Unicode NFC, case-folded (macOS volumes are case-insensitive by default), no trailing slash, `//` collapsed. */
export function pathKey(p: string): string {
  let s = p
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s.toLowerCase()
}

/**
 * Join path pieces from a source catalog (which may contain trailing/leading slashes). Always with `/`: Lightroom and
 * digiKam store `/` on Windows too, and the catalog may come from another system.
 */
export function joinSource(...parts: (string | null | undefined)[]): string {
  const p = posix.join(...parts.filter((s): s is string => !!s))
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

/** Parse an ISO-like timestamp's wall-clock part (offset ignored) → ms "as if UTC". */
export function wallClock(s: string | null | undefined): number | null {
  if (!s) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/.exec(s.trim())
  if (!m) return null
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0)
  return Number.isFinite(t) ? t : null
}

// --- Orientation ------------------------------------------------------------------------------
// EXIF orientation o maps a stored-pixel normalised point (u,v) to display space. 1,2,3,4,5,7 are
// involutions; 6 and 8 are each other's inverse.

function mapPoint(o: number, u: number, v: number): [number, number] {
  switch (o) {
    case 2:
      return [1 - u, v]
    case 3:
      return [1 - u, 1 - v]
    case 4:
      return [u, 1 - v]
    case 5:
      return [v, u]
    case 6:
      return [1 - v, u]
    case 7:
      return [1 - v, 1 - u]
    case 8:
      return [v, 1 - u]
    default:
      return [u, v]
  }
}

const inverseOf = (o: number): number => (o === 6 ? 8 : o === 8 ? 6 : o)

function mapBox(o: number, b: Box): Box {
  const [ax, ay] = mapPoint(o, b.x, b.y)
  const [bx, by] = mapPoint(o, b.x + b.w, b.y + b.h)
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) }
}

const validOri = (o: number | null | undefined): number => (o && o >= 1 && o <= 8 ? o : 1)

/** Re-express a box from one display orientation in another (via stored-pixel space), clamped to 0..1. */
export function reorientBox(b: Box, from: number | null | undefined, to: number | null | undefined): Box {
  const f = validOri(from)
  const t = validOri(to)
  const stored = f === 1 ? b : mapBox(inverseOf(f), b)
  const out = t === 1 ? stored : mapBox(t, stored)
  const x = Math.min(1, Math.max(0, out.x))
  const y = Math.min(1, Math.max(0, out.y))
  return { x, y, w: Math.max(0, Math.min(1 - x, out.w)), h: Math.max(0, Math.min(1 - y, out.h)) }
}

/**
 * Lightroom `Adobe_images.orientation`: the display edge on which the stored image's top edge (A→B) lies,
 * corners A..D = display TL, TR, BR, BL. Documented: AB=1, BC=6, CD=3, DA=8; mirrored variants derived.
 */
const LR_ORIENTATION: Record<string, number> = { AB: 1, BA: 2, CD: 3, DC: 4, AD: 5, BC: 6, CB: 7, DA: 8 }
export const lrOrientation = (s: string | null | undefined): number => (s ? (LR_ORIENTATION[s.toUpperCase()] ?? 1) : 1)

/** English label names (Lightroom default label set / digiKam color names) → CK labels. */
export function mapLabelName(name: string): ColorLabel | null {
  switch (name.trim().toLowerCase()) {
    case 'red':
      return 'red'
    case 'yellow':
      return 'yellow'
    case 'green':
      return 'green'
    case 'blue':
      return 'blue'
    case 'purple':
    case 'magenta':
      return 'purple'
    default:
      return null
  }
}

export const cleanText = (s: unknown): string | null => (typeof s === 'string' && s.trim() ? s.trim() : null)
