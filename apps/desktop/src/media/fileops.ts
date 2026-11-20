import { constants } from 'node:fs'
import { copyFile, stat, writeFile, rm } from 'node:fs/promises'
import type { WriteTags } from 'exiftool-vendored'
import { openImage, type DecodeInput } from './decode'
import { exiftool } from './metadata'
import { t } from '@shared/i18n'

/**
 * Media handlers for file export (LIB-10) and LLM uploads (AI_ARCHITECTURE §6.3). Stateless; never writes originals:
 * every write targets a new file created exclusively (`wx` / COPYFILE_EXCL) at a path Core chose.
 */

export type ExportMetadata = 'all' | 'strip_gps' | 'none'

export interface CatalogFields {
  rating: number
  label: string | null
  title: string | null
  caption: string | null
  keywords: string[]
  hierarchical: string[]
}

export interface ExportFileParams {
  input: DecodeInput
  /** XMP sidecar of the original (user edits when the write policy is "sidecar"). */
  sidecar: string | null
  out: string
  /** Original mode: where to copy the sidecar (null = don't). */
  sidecarOut: string | null
  mode: 'original' | 'jpeg'
  longEdge: number
  quality: number
  metadata: ExportMetadata
  /** Catalog state embedded into JPEG exports when metadata ≠ none. */
  catalog: CatalogFields | null
}

export interface ExportFileResult {
  bytes: number
  w: number | null
  h: number | null
  warnings: string[]
}

const OW = '-overwrite_original'
/** Location tags in EXIF GPS IFD, XMP (exif:GPS*), and QuickTime. */
export const STRIP_GPS_ARGS = [OW, '-gps:all=', '-xmp:gps*=', '-GPSCoordinates=']
/** Tags never copied from the original into a re-encoded JPEG (pixels are already oriented, sRGB, no previews). */
const NO_COPY = [
  '--Orientation',
  '--ICC_Profile:all',
  '--ThumbnailImage',
  '--PreviewImage',
  '--JpgFromRaw',
  '--OtherImage',
  '--ExifImageWidth',
  '--ExifImageHeight'
]

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function exif(file: string, tags: WriteTags, args: string[]): Promise<void> {
  await exiftool().write(file, tags, { writeArgs: args })
}

/** MWG composites (exiftool-vendored default): Description/Keywords fan out to EXIF, IPTC and XMP in one tag each. */
function catalogTags(c: CatalogFields): WriteTags {
  const tags: WriteTags = {}
  if (c.rating > 0) tags.Rating = c.rating
  if (c.label) tags.Label = c.label
  if (c.title) tags.Title = c.title
  if (c.caption) tags.Description = c.caption
  if (c.keywords.length) tags.Keywords = c.keywords
  if (c.hierarchical.length) tags.HierarchicalSubject = c.hierarchical
  return tags
}

async function exportOriginal(p: ExportFileParams, warnings: string[], created: string[]): Promise<void> {
  await copyFile(p.input.path, p.out, constants.COPYFILE_EXCL)
  created.push(p.out)
  const sidecarOut = p.metadata !== 'none' && p.sidecar && p.sidecarOut ? p.sidecarOut : null
  if (sidecarOut) {
    await copyFile(p.sidecar!, sidecarOut, constants.COPYFILE_EXCL)
    created.push(sidecarOut)
  }
  if (p.metadata === 'strip_gps') {
    await exif(p.out, {}, STRIP_GPS_ARGS)
    if (sidecarOut) await exif(sidecarOut, {}, STRIP_GPS_ARGS)
  } else if (p.metadata === 'none') {
    if (p.input.mt === 'raw') {
      // Deleting all tags can make RAW files unreadable: keep camera EXIF, drop location and descriptive metadata.
      await exif(p.out, {}, [...STRIP_GPS_ARGS, '-xmp:all=', '-iptc:all='])
      warnings.push(t('media.export.rawMetadataKept'))
    } else await exif(p.out, {}, [OW, '-all=', '--ICC_Profile:all'])
  }
}

async function exportJpeg(p: ExportFileParams, warnings: string[], created: string[]): Promise<{ w: number; h: number }> {
  const img = await openImage(p.input, p.longEdge)
  const { data, info } = await img
    .resize({ width: p.longEdge, height: p.longEdge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: p.quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true })
  await writeFile(p.out, data, { flag: 'wx' })
  created.push(p.out)
  if (p.metadata !== 'none') {
    try {
      await exif(p.out, {}, [OW, '-tagsFromFile', p.input.path, '-all:all', ...NO_COPY])
    } catch (e) {
      warnings.push(t('media.export.metadataCopyFailed', { error: errText(e) }))
    }
    if (p.sidecar) {
      try {
        await exif(p.out, {}, [OW, '-tagsFromFile', p.sidecar, '-xmp:all'])
      } catch (e) {
        warnings.push(t('media.export.sidecarMergeFailed', { error: errText(e) }))
      }
    }
    if (p.catalog) {
      const tags = catalogTags(p.catalog)
      if (Object.keys(tags).length) await exif(p.out, tags, [OW])
    }
    // Always last, after every copy step.
    if (p.metadata === 'strip_gps') await exif(p.out, {}, STRIP_GPS_ARGS)
  }
  return { w: info.width, h: info.height }
}

export async function exportFile(p: ExportFileParams): Promise<ExportFileResult> {
  const warnings: string[] = []
  const created: string[] = []
  let dims: { w: number; h: number } | null = null
  try {
    if (p.mode === 'original') await exportOriginal(p, warnings, created)
    else dims = await exportJpeg(p, warnings, created)
  } catch (e) {
    // Never leave a half-written export behind; only files this call created are removed.
    for (const f of created) await rm(f, { force: true })
    throw e
  }
  const s = await stat(p.out)
  return { bytes: s.size, w: dims?.w ?? null, h: dims?.h ?? null, warnings }
}

/** LLM upload image: oriented, ≤ maxEdge, JPEG, all metadata stripped (sharp drops EXIF/XMP/ICC by default). */
export async function jpegForUpload(p: { input: DecodeInput; maxEdge: number; quality: number }): Promise<{ data: Uint8Array; w: number; h: number }> {
  const edge = Math.max(64, Math.min(1024, p.maxEdge))
  const img = await openImage(p.input, edge)
  const { data, info } = await img
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: Math.max(40, Math.min(95, p.quality)) })
    .toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), w: info.width, h: info.height }
}
