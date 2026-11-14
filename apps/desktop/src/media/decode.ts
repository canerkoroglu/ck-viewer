import sharp, { type Sharp } from 'sharp'
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { readFile, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { promisify } from 'node:util'
import { rgbaToThumbHash } from 'thumbhash'
import { BROWSER_VIDEO, SHARP_DECODABLE, SHARP_FAST } from '@shared/formats'
import type { MediaType } from '@shared/types'
import { exiftool } from './metadata'
import { HelperError, imageio, type HelperRender } from './imageio'

/**
 * Decoder routing (media compatibility):
 *   JPEG/PNG/WebP/GIF/TIFF        → sharp (fast common path); helper on failure
 *   RAW                           → ck-imageio full sensor decode (CIRAWFilter, demosaiced at the requested size);
 *                                   embedded preview (ExifTool) only when the camera is unsupported / helper missing
 *   HEIC/HEIF/AVIF/JXL/PSD/JP2/…  → ck-imageio (ImageIO; HDR gain-map HEIC renders its SDR base image)
 *   video                         → ck-imageio poster (AVAssetImageGenerator, preferred transform applied) + metadata
 * `sips`/`qlmanage` remain only as fallbacks when the helper binary is absent.
 *
 * RAW thumbnails: the grid shows the embedded EXIF thumbnail (tier 0, stored by the scanner) instantly; the thumb task
 * then renders tiers + the shared analysis image from the real RAW decode at ≤1280 px (CIRAWFilter scaleFactor keeps
 * this at ~0.3–1 s per 24–26 MP file on Apple Silicon), so grid, viewer and faces all see the same colour/orientation.
 */

const run = promisify(execFile)

sharp.concurrency(Math.max(1, Math.floor(availableParallelism() / 2)))
sharp.cache({ memory: 256, items: 64, files: 0 })

export interface DecodeInput {
  path: string
  ext: string
  mt: MediaType
  /** EXIF orientation of the original (needed for RAW embedded previews). */
  orientation?: number | null
}

/** Which engine produced the pixels: `raw` = full sensor decode, `embedded`/`exiftool` = camera preview only. */
export type Decoder = 'sharp' | 'imageio' | 'raw' | 'embedded' | 'exiftool' | 'sips' | 'video' | 'quicklook' | 'placeholder'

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

const LIMIT = { limitInputPixels: 400_000_000, failOn: 'truncated' as const, sequentialRead: true }
let tmpRoot: string | null = null
let tmpSeq = 0
function tmp(): string {
  tmpRoot ??= mkdtempSync(join(tmpdir(), 'ck-media-'))
  return tmpRoot
}
const tmpFile = (ext: string) => join(tmp(), `${process.pid}-${++tmpSeq}.${ext}`)
export function cleanupTmp(): void {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true })
  tmpRoot = null
}

/** Applies an EXIF orientation (1–8) to a pipeline whose pixels are stored un-rotated. */
function orient(img: Sharp, o: number | null | undefined): Sharp {
  switch (o) {
    case 2:
      return img.flop()
    case 3:
      return img.rotate(180)
    case 4:
      return img.flip()
    case 5:
      return img.rotate(90).flop()
    case 6:
      return img.rotate(90)
    case 7:
      return img.rotate(270).flop()
    case 8:
      return img.rotate(270)
    default:
      return img
  }
}

const stillInfo = (decoder: Decoder, width: number | null = null, height: number | null = null, frameCount: number | null = 1, hdr = false): MediaInfo => ({
  decoder,
  width,
  height,
  frameCount,
  hdr,
  video: null
})

async function rawPreview(input: DecodeInput): Promise<Sharp | null> {
  for (const tag of ['JpgFromRaw', 'PreviewImage', 'OtherImage', 'ThumbnailImage'] as const) {
    try {
      const buf = await exiftool().extractBinaryTagToBuffer(tag, input.path)
      if (!buf || buf.length < 2048) continue
      const meta = await sharp(buf).metadata()
      if (!meta.width || meta.width < 320) continue
      const img = sharp(buf, LIMIT)
      return meta.orientation && meta.orientation > 1 ? img.autoOrient() : orient(img, input.orientation)
    } catch {
      /* try next tag */
    }
  }
  return null
}

/** Fallback when ck-imageio is missing: macOS ImageIO via `sips`. */
async function sipsDecode(path: string, maxEdge: number): Promise<Sharp | null> {
  if (process.platform !== 'darwin') return null
  const out = tmpFile('jpg')
  try {
    await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', '-Z', String(maxEdge), path, '--out', out], {
      timeout: 60000
    })
    const buf = await readFile(out)
    return sharp(buf, LIMIT).autoOrient()
  } catch {
    return null
  } finally {
    rmSync(out, { force: true })
  }
}

/** Fallback when ck-imageio is missing: video poster via QuickLook. */
async function quickLookPoster(path: string, maxEdge: number): Promise<Sharp | null> {
  if (process.platform !== 'darwin') return null
  const dir = mkdtempSync(join(tmp(), 'ql-'))
  try {
    await run('/usr/bin/qlmanage', ['-t', '-s', String(maxEdge), '-o', dir, path], { timeout: 60000 })
    const f = readdirSync(dir).find((n) => n.startsWith(basename(path)))
    if (!f) return null
    return sharp(await readFile(join(dir, f)), LIMIT)
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Reads a packed-RGB file written by the helper into a sharp pipeline (no lossy intermediate). */
async function rgbFile(path: string, w: number, h: number): Promise<Sharp> {
  try {
    const buf = await readFile(path)
    if (!w || !h || buf.length !== w * h * 3) throw new Error('ck-imageio: truncated RGB output')
    return sharp(buf, { raw: { width: w, height: h, channels: 3 } })
  } finally {
    await rm(path, { force: true })
  }
}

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

/** Neutral 16:9 tile for videos no installed decoder can open (keeps metadata/playability visible in the grid). */
function placeholderPoster(): Sharp {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#2a2d33"/>
    <circle cx="320" cy="180" r="54" fill="#3c4048"/><path d="M302 150 L352 180 L302 210 Z" fill="#9aa0aa"/></svg>`
  return sharp(Buffer.from(svg)).flatten({ background: '#2a2d33' })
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

/** Oriented pipeline + provenance for any supported input; throws when no decoder handles it. */
export async function openDecoded(input: DecodeInput, maxEdge: number): Promise<Opened> {
  const ext = input.ext.toLowerCase()
  if (input.mt === 'video') return openVideo(input, maxEdge)
  if (input.mt === 'raw') {
    const viaHelper = await helperImage(input, maxEdge)
    if (viaHelper) return viaHelper
    const p = await rawPreview(input)
    if (p) return { img: p, info: stillInfo('exiftool') }
    const s = await sipsDecode(input.path, maxEdge)
    if (s) return { img: s, info: stillInfo('sips') }
    throw new Error('RAW without usable embedded preview')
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
  const s = await sipsDecode(input.path, maxEdge)
  if (s) return { img: s, info: stillInfo('sips') }
  throw new Error(`Unsupported format: ${ext}`)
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
  if (h && (input.mt === 'raw' || (input.mt === 'image' && !SHARP_FAST[ext]) || (maxEdge === null && (ext === 'tif' || ext === 'tiff')))) {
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
