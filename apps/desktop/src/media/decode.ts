import sharp, { type Sharp } from 'sharp'
import { availableParallelism } from 'node:os'
import { rm } from 'node:fs/promises'
import { rgbaToThumbHash } from 'thumbhash'
import { BROWSER_VIDEO, SHARP_DECODABLE, SHARP_FAST } from '@shared/formats'
import type { MediaType } from '@shared/types'
import { t } from '@shared/i18n'
import { HelperError, imageio, type HelperRender } from './imageio'
import { wicImage } from './wic'
import { normRotation, swapsAxes } from '@shared/rotation'
import { LIMIT, orient, placeholderPoster, quickLookPoster, rawPreview, rgbFile, sipsDecode, tmpFile } from './sources'

/**
 * Decoder routing (media compatibility):
 *   JPEG/PNG/WebP/GIF/TIFF        → sharp (fast common path); helper on failure
 *   RAW                           → ck-imageio full sensor decode (CIRAWFilter, demosaiced at the requested size);
 *                                   embedded preview (ExifTool) only when the camera is unsupported / helper missing
 *   HEIC/HEIF/AVIF/JXL/PSD/JP2/…  → ck-imageio (ImageIO; HDR gain-map HEIC renders its SDR base image)
 *   video                         → ck-imageio poster (AVAssetImageGenerator, preferred transform applied) + metadata
 * On Windows, stills sharp can't read (HEIC/HEIF, BMP, ICO…) go through ck-wic (Windows' own codecs, wic.ts).
 * `sips`/`qlmanage` remain only as fallbacks when the helper binary is absent.
 *
 * RAW thumbnails: the grid shows the embedded EXIF thumbnail (tier 0, stored by the scanner) instantly; the thumb task
 * then renders tiers + the shared analysis image from the real RAW decode at ≤1280 px (CIRAWFilter scaleFactor keeps
 * this at ~0.3–1 s per 24–26 MP file on Apple Silicon), so grid, viewer and faces all see the same colour/orientation.
 */

// Threads inside one libvips pipeline. Speed comes from running many pipelines side by side (the size of the libuv
// pool, main/supervisor.ts): more threads per pipeline only get in each other's way, also for a single large photo.
sharp.concurrency(Math.min(2, availableParallelism()))
sharp.cache({ memory: 256, items: 64, files: 0 })

export interface DecodeInput {
  path: string
  ext: string
  mt: MediaType
  /** EXIF orientation of the original (needed for RAW embedded previews). */
  orientation?: number | null
  /** User rotation (clockwise degrees, catalog-only) applied on top of the file's orientation; stills only. */
  rotation?: number | null
}

/** Which engine produced the pixels: `raw` = full sensor decode, `embedded`/`exiftool` = camera preview only. */
export type Decoder = 'sharp' | 'imageio' | 'wic' | 'raw' | 'embedded' | 'exiftool' | 'sips' | 'video' | 'quicklook' | 'placeholder'

export type Playable = 'native' | 'proxy' | 'unsupported'

export interface VideoInfo {
  durationMs: number | null
  codec: string | null
  audioCodec: string | null
  fps: number | null
  hasAudio: boolean
  hdr: boolean
  playable: Playable
}

export interface MediaInfo {
  decoder: Decoder
  /** Oriented full-resolution size (RAW: sensor size; video: display size). */
  width: number | null
  height: number | null
  frameCount: number | null
  hdr: boolean
  video: VideoInfo | null
}

export interface Opened {
  img: Sharp
  info: MediaInfo
}

const stillInfo = (decoder: Decoder, width: number | null = null, height: number | null = null, frameCount: number | null = 1, hdr = false): MediaInfo => ({
  decoder,
  width,
  height,
  frameCount,
  hdr,
  video: null
})

const decoderOf = (r: HelperRender): Decoder => (r.engine === 'raw' ? 'raw' : r.engine === 'embedded' ? 'embedded' : 'imageio')

/** Helper decode to packed RGB; null when the helper is missing or cannot decode this file (caller falls back). */
async function helperImage(input: DecodeInput, maxEdge: number): Promise<Opened | null> {
  const h = imageio()
  if (!h) return null
  const out = tmpFile('rgb')
  try {
    const r = await h.render({ path: input.path, out, maxPixel: maxEdge, format: 'rgb' })
    const img = await rgbFile(out, r.outWidth, r.outHeight)
    return { img, info: stillInfo(decoderOf(r), r.width, r.height, r.frameCount, r.hdr) }
  } catch (err) {
    await rm(out, { force: true })
    if (err instanceof HelperError) return null
    throw err
  }
}

/** Windows' own codecs (HEIC, BMP, ICO…); null elsewhere or when they can't read the file either. */
async function wicStill(path: string, maxEdge: number): Promise<Opened | null> {
  try {
    const w = await wicImage(path, maxEdge)
    return w && { img: w.img, info: stillInfo('wic', w.width, w.height, w.frameCount) }
  } catch (err) {
    if (err instanceof HelperError && err.code === 'nocodec') throw new Error(t('media.errors.heicCodec'), { cause: err })
    throw err
  }
}

async function openVideo(input: DecodeInput, maxEdge: number): Promise<Opened> {
  const h = imageio()
  const ext = input.ext.toLowerCase()
  if (h) {
    const out = tmpFile('rgb')
    try {
      const v = await h.video({ path: input.path, out, maxPixel: Math.max(maxEdge, 256), format: 'rgb' })
      const img = await rgbFile(out, v.outWidth ?? 0, v.outHeight ?? 0)
      const video: VideoInfo = {
        durationMs: v.durationMs || null,
        codec: v.codec || null,
        audioCodec: v.audioCodec,
        fps: v.fps || null,
        hasAudio: v.hasAudio,
        hdr: v.hdr,
        playable: v.playable
      }
      return { img, info: { decoder: 'video', width: v.width, height: v.height, frameCount: null, hdr: v.hdr, video } }
    } catch (err) {
      await rm(out, { force: true })
      if (!(err instanceof HelperError) || err.code !== 'unsupported') throw err
    }
  }
  // AVFoundation can't open it (webm/mkv/wmv/flv…) or no helper: WebM (VP8/VP9/AV1) still plays in Chromium; without
  // the helper codecs can't be probed, so Chromium-friendly containers are assumed playable.
  const playable: Playable = ext === 'webm' || (!h && BROWSER_VIDEO[ext]) ? 'native' : 'unsupported'
  const video: VideoInfo = { durationMs: null, codec: null, audioCodec: null, fps: null, hasAudio: false, hdr: false, playable }
  const ql = await quickLookPoster(input.path, Math.max(maxEdge, 512))
  return { img: ql ?? placeholderPoster(), info: { ...stillInfo(ql ? 'quicklook' : 'placeholder', null, null, null), video } }
}

async function openSharp(input: DecodeInput): Promise<Opened> {
  const img = sharp(input.path, LIMIT)
  const m = await img.metadata()
  const swap = (m.orientation ?? 1) >= 5
  const w = m.width ?? null
  const h = m.pageHeight ?? m.height ?? null
  return { img: img.autoOrient(), info: stillInfo('sharp', swap ? h : w, swap ? w : h, m.pages ?? 1) }
}

/**
 * Oriented pipeline + provenance for any supported input, with the user rotation applied (thumbnails, previews,
 * full renders, faces, embeddings and exports all see the rotated pixels); throws when no decoder handles it.
 */
export async function openDecoded(input: DecodeInput, maxEdge: number): Promise<Opened> {
  const turn = input.mt === 'video' ? 0 : normRotation(input.rotation)
  const o = await openOriented(input, maxEdge, turn)
  if (!turn || o.rotated) return { img: o.img, info: o.info }
  // Every decoder path ends in autoOrient() or raw pixels, both of which compose with one more rotate().
  const info = swapsAxes(turn) ? { ...o.info, width: o.info.height, height: o.info.width } : o.info
  return { img: o.img.rotate(turn), info }
}

async function openOriented(input: DecodeInput, maxEdge: number, turn: number): Promise<Opened & { rotated?: boolean }> {
  const ext = input.ext.toLowerCase()
  if (input.mt === 'video') return openVideo(input, maxEdge)
  if (input.mt === 'raw') {
    const viaHelper = await helperImage(input, maxEdge)
    if (viaHelper) return viaHelper
    // The embedded preview may be oriented with rotate() already (a second rotate() would replace it): pass the turn in.
    const p = await rawPreview(input.path, input.orientation, turn)
    if (p) return { img: p, info: stillInfo('exiftool'), rotated: true }
    const s = await sipsDecode(input.path, maxEdge)
    if (s) return { img: s, info: stillInfo('sips') }
    throw new Error(t('media.errors.rawNoPreview'))
  }
  if (SHARP_FAST[ext]) {
    try {
      return await openSharp(input)
    } catch (err) {
      const viaHelper = await helperImage(input, maxEdge)
      if (viaHelper) return viaHelper
      const s = await sipsDecode(input.path, maxEdge)
      if (s) return { img: s, info: stillInfo('sips') }
      throw err
    }
  }
  const viaHelper = await helperImage(input, maxEdge)
  if (viaHelper) return viaHelper
  if (SHARP_DECODABLE[ext]) {
    try {
      return await openSharp(input)
    } catch {
      /* fall through to sips */
    }
  }
  const w = await wicStill(input.path, maxEdge)
  if (w) return w
  const s = await sipsDecode(input.path, maxEdge)
  if (s) return { img: s, info: stillInfo('sips') }
  throw new Error(t('media.errors.unsupportedFormat', { ext }))
}

/** Returns an oriented sharp pipeline for any supported input; throws when no decoder handles it. */
export async function openImage(input: DecodeInput, maxEdge: number): Promise<Sharp> {
  return (await openDecoded(input, maxEdge)).img
}

export interface RgbImage {
  w: number
  h: number
  /** Packed RGB, 3 bytes/pixel. */
  data: Uint8Array
}

/** Rotate a small JPEG (embedded thumbnail) per EXIF orientation; returns WebP. */
export function orientBuffer(jpeg: Uint8Array, o: number): Promise<Buffer> {
  return orient(sharp(jpeg, LIMIT), o).webp({ quality: 75 }).toBuffer()
}

/** Analysis image plus how it was decoded (thumb task stores the provenance/video facts). */
export async function analysisWithInfo(input: DecodeInput, maxEdge = 1280): Promise<{ a: RgbImage; info: MediaInfo }> {
  const { img, info: meta } = await openDecoded(input, maxEdge)
  const { data, info } = await img
    .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { a: { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }, info: meta }
}

/** Oriented sRGB analysis image (≤ maxEdge), shared by thumbnails, hashes, faces, embeddings. */
export async function analysisImage(input: DecodeInput, maxEdge = 1280): Promise<RgbImage> {
  return (await analysisWithInfo(input, maxEdge)).a
}

const fromRgb = (a: RgbImage) => sharp(Buffer.from(a.data.buffer, a.data.byteOffset, a.data.byteLength), { raw: { width: a.w, height: a.h, channels: 3 } })

export interface ThumbTier {
  tier: number
  w: number
  h: number
  mime: string
  data: Uint8Array
}

export async function encodeTier(a: RgbImage, tier: number): Promise<ThumbTier> {
  const { data, info } = await fromRgb(a)
    .resize(tier, tier, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: tier <= 160 ? 72 : 78, effort: 2, smartSubsample: true })
    .toBuffer({ resolveWithObject: true })
  return { tier, w: info.width, h: info.height, mime: 'image/webp', data: new Uint8Array(data) }
}

export async function thumbHashOf(a: RgbImage): Promise<Uint8Array> {
  const { data, info } = await fromRgb(a).resize(100, 100, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return rgbaToThumbHash(info.width, info.height, data)
}

export async function dominantOf(a: RgbImage): Promise<number> {
  const { data } = await fromRgb(a).resize(1, 1, { kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true })
  return (data[0] << 16) | (data[1] << 8) | data[2]
}

/** 64-bit difference hash (dHash) on a 9×8 grayscale image, as a signed int64 decimal string. */
export async function dHashOf(a: RgbImage): Promise<string> {
  const { data } = await fromRgb(a).greyscale().resize(9, 8, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true })
  let h = 0n
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      h <<= 1n
      if (data[y * 9 + x] > data[y * 9 + x + 1]) h |= 1n
    }
  return BigInt.asIntN(64, h).toString()
}

/** Variance of the 4-neighbour Laplacian on a grayscale image (higher = sharper). */
export function laplacianVariance(gray: Uint8Array, w: number, h: number): number {
  let sum = 0
  let sum2 = 0
  let n = 0
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const l = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * gray[i]
      sum += l
      sum2 += l * l
      n++
    }
  if (!n) return 0
  const mean = sum / n
  return sum2 / n - mean * mean
}

export async function blurOf(a: RgbImage): Promise<number> {
  const { data, info } = await fromRgb(a).greyscale().resize(512, 512, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true })
  return laplacianVariance(data, info.width, info.height)
}

/** Encoded image bytes (e.g. a stored WebP thumbnail) → packed RGB. */
export async function decodeRgb(bytes: Uint8Array): Promise<RgbImage> {
  const { data, info } = await sharp(bytes).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  return { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
}

/** Sharpness of a normalised region of the analysis image (face focus check). */
export async function regionSharpness(a: RgbImage, box: { x: number; y: number; w: number; h: number }): Promise<number> {
  const left = Math.max(0, Math.floor(box.x * a.w))
  const top = Math.max(0, Math.floor(box.y * a.h))
  const width = Math.max(8, Math.min(a.w - left, Math.round(box.w * a.w)))
  const height = Math.max(8, Math.min(a.h - top, Math.round(box.h * a.h)))
  const { data, info } = await fromRgb(a)
    .extract({ left, top, width, height })
    .greyscale()
    .resize(160, 160, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return laplacianVariance(data, info.width, info.height)
}

export async function cropRegion(a: RgbImage, box: { x: number; y: number; w: number; h: number }, size: number, margin = 0.25): Promise<Uint8Array> {
  const cx = (box.x + box.w / 2) * a.w
  const cy = (box.y + box.h / 2) * a.h
  const side = Math.max(box.w * a.w, box.h * a.h) * (1 + margin * 2)
  const left = Math.max(0, Math.round(cx - side / 2))
  const top = Math.max(0, Math.round(cy - side / 2))
  const width = Math.max(4, Math.min(a.w - left, Math.round(side)))
  const height = Math.max(4, Math.min(a.h - top, Math.round(side)))
  const buf = await fromRgb(a).extract({ left, top, width, height }).resize(size, size, { fit: 'cover' }).webp({ quality: 80 }).toBuffer()
  return new Uint8Array(buf)
}

/** Chromium's practical decode limit: full renders are capped to this edge. */
export const MAX_FULL_EDGE = 16384

export interface ViewerJpeg {
  w: number
  h: number
  bytes: number
  decoder: Decoder
  /** Source was larger than MAX_FULL_EDGE and was downscaled (full renders only). */
  capped: boolean
}

/**
 * Viewer JPEG (2560-px preview, or full resolution when maxEdge is null). RAW and non-sharp formats are rendered and
 * encoded by the helper directly (RAW through the sensor decode); others go through sharp.
 */
export async function writeViewerJpeg(input: DecodeInput, out: string, maxEdge: number | null, quality: number): Promise<ViewerJpeg> {
  const h = imageio()
  const ext = input.ext.toLowerCase()
  // A user-rotated photo goes through openDecoded (the helper's direct JPEG would come out unrotated).
  if (
    h &&
    !normRotation(input.rotation) &&
    (input.mt === 'raw' || (input.mt === 'image' && !SHARP_FAST[ext]) || (maxEdge === null && (ext === 'tif' || ext === 'tiff')))
  ) {
    try {
      const r = await h.render({ path: input.path, out, maxPixel: maxEdge, format: 'jpeg', quality: quality / 100 })
      return { w: r.outWidth, h: r.outHeight, bytes: r.bytes, decoder: decoderOf(r), capped: r.capped }
    } catch (err) {
      if (!(err instanceof HelperError)) throw err
    }
  }
  const edge = maxEdge ?? MAX_FULL_EDGE
  const { img, info: meta } = await openDecoded(input, edge)
  const info = await img
    .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .jpeg({ quality, mozjpeg: false, chromaSubsampling: '4:4:4' })
    .toFile(out)
  const capped = maxEdge === null && Math.max(meta.width ?? 0, meta.height ?? 0) > MAX_FULL_EDGE
  return { w: info.width, h: info.height, bytes: info.size, decoder: meta.decoder, capped }
}

/** 2560-px JPEG preview for the viewer (RAW/HEIC/TIFF/huge files). */
export async function writePreview(input: DecodeInput, out: string, maxEdge = 2560): Promise<{ w: number; h: number; bytes: number }> {
  const r = await writeViewerJpeg(input, out, maxEdge, 88)
  return { w: r.w, h: r.h, bytes: r.bytes }
}

/** Full-resolution JPEG (q 92) of any non-browser-native photo; RAW from the full sensor decode. */
export function writeFull(input: DecodeInput, out: string): Promise<ViewerJpeg> {
  return writeViewerJpeg(input, out, null, 92)
}
