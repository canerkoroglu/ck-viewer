import type { MediaType } from './types'

export const IMAGE_EXTS = ['jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'tif', 'tiff', 'bmp', 'avif', 'heic', 'heif', 'hif', 'jxl'] as const
export const RAW_EXTS = [
  'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'pef', 'dng', 'srw', '3fr', 'erf', 'kdc', 'mrw', 'x3f', 'iiq', 'rwl'
] as const
export const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg', 'wmv'] as const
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

const EXCLUDED_DIRS = flags([
  '@eaDir',
  '$RECYCLE.BIN',
  'System Volume Information',
  'node_modules'
])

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
