import type { MediaType } from './types'

/**
 * Extensions the library scans. Images/RAW beyond sharp's set are decoded by the macOS `ck-imageio` helper
 * (ImageIO + CIRAWFilter); the list was derived from the helper's `types` op (CGImageSourceCopyTypeIdentifiers /
 * AVURLAsset.audiovisualTypes on macOS 26) and each family verified with fixtures (scripts/make-media-fixtures.mjs).
 * `kdc`/`x3f` are not in ImageIO's list: they render from the embedded preview (ExifTool). `.ts` is deliberately
 * absent (TypeScript sources); `.aae` edit sidecars are ignored.
 */
export const IMAGE_EXTS = [
  'jpg',
  'jpeg',
  'jpe',
  'png',
  'webp',
  'gif',
  'tif',
  'tiff',
  'bmp',
  'dib',
  'avif',
  'heic',
  'heif',
  'hif',
  'heics',
  'avci',
  'jxl',
  'psd',
  'jp2',
  'j2k',
  'jpf',
  'jpx',
  'j2c',
  'ico',
  'icns',
  'tga',
  'exr',
  'hdr',
  'pbm',
  'pgm',
  'ppm',
  'pfm',
  'dds',
  'astc',
  'ktx',
  'mpo'
] as const
export const RAW_EXTS = [
  'cr2',
  'cr3',
  'crw',
  'nef',
  'nrw',
  'nefx',
  'arw',
  'axr',
  'srf',
  'sr2',
  'raf',
  'orf',
  'ori',
  'rw2',
  'raw',
  'rwl',
  'pef',
  'dng',
  'srw',
  '3fr',
  'fff',
  'erf',
  'dcr',
  'kdc',
  'mrw',
  'mos',
  'x3f',
  'iiq'
] as const
/** AVFoundation decodes mp4/mov/m4v/3gp/3g2/mts/m2ts/mpg/mpeg/vob/dv (and most avi); webm/mkv/wmv are listed for completeness. */
export const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'mts', 'm2ts', '3gp', '3g2', 'mpg', 'mpeg', 'vob', 'dv', 'wmv'] as const
export const SIDECAR_EXTS = ['xmp'] as const

const IMAGE = new Set<string>(IMAGE_EXTS)
const RAW = new Set<string>(RAW_EXTS)
const VIDEO = new Set<string>(VIDEO_EXTS)

export function mediaTypeOf(ext: string): MediaType | null {
  const e = ext.toLowerCase()
  if (IMAGE.has(e)) return 'image'
  if (RAW.has(e)) return 'raw'
  if (VIDEO.has(e)) return 'video'
  return null
}

const flags = (keys: string[]): Record<string, true> => Object.fromEntries(keys.map((k) => [k, true]))

/** Formats Chromium decodes natively (viewer can load the original directly). */
export const BROWSER_NATIVE = flags(['jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'avif', 'bmp'])
/** Video containers Chromium usually plays (codec permitting). */
export const BROWSER_VIDEO = flags(['mp4', 'm4v', 'mov', 'webm'])
/** Formats sharp decodes directly (prebuilt libvips, no HEVC). */
export const SHARP_DECODABLE = flags(['jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'tif', 'tiff', 'avif'])
/** The fast common path kept on sharp; everything else prefers the ImageIO helper when present. */
export const SHARP_FAST = flags(['jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'tif', 'tiff'])
/** Live Photo stills: a same-stem `.mov`/`.mp4` next to one of these is its motion part. */
export const LIVE_STILL = flags(['heic', 'heif', 'hif', 'jpg', 'jpeg', 'dng'])
export const LIVE_MOTION = flags(['mov', 'mp4'])

const EXCLUDED_DIRS = flags(['@eaDir', '$RECYCLE.BIN', 'System Volume Information', 'node_modules'])

/** Lightroom/Capture One/Photos internals that must never be scanned. */
export function isExcludedDir(name: string): boolean {
  if (name.startsWith('.')) return true
  if (EXCLUDED_DIRS[name]) return true
  const l = name.toLowerCase()
  return (
    l.endsWith('.lrdata') ||
    l.endsWith('.photoslibrary') ||
    l.endsWith('.photolibrary') ||
    l.endsWith('.aplibrary') ||
    l.endsWith('.cocatalog') ||
    l.endsWith('.app')
  )
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase()
}

export function stemOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i <= 0 ? name : name.slice(0, i)
}
