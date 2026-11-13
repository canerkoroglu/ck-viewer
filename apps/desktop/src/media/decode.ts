import sharp, { type Sharp } from 'sharp'
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { promisify } from 'node:util'
import { rgbaToThumbHash } from 'thumbhash'
import { SHARP_DECODABLE } from '@shared/formats'
import type { MediaType } from '@shared/types'
import { exiftool } from './metadata'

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

const LIMIT = { limitInputPixels: 400_000_000, failOn: 'truncated' as const, sequentialRead: true }
let tmpRoot: string | null = null
function tmp(): string {
  tmpRoot ??= mkdtempSync(join(tmpdir(), 'ck-media-'))
  return tmpRoot
}
export function cleanupTmp(): void {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true })
  tmpRoot = null
}

/** Applies an EXIF orientation (1–8) to a pipeline whose pixels are stored un-rotated. */
function orient(img: Sharp, o: number | null | undefined): Sharp {
  switch (o) {
    case 2: return img.flop()
    case 3: return img.rotate(180)
    case 4: return img.flip()
    case 5: return img.rotate(90).flop()
    case 6: return img.rotate(90)
    case 7: return img.rotate(270).flop()
    case 8: return img.rotate(270)
    default: return img
  }
}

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

/** macOS ImageIO via `sips` (HEIC/HEIF, JXL, BMP, RAW fallback). OS-licensed codecs; nothing bundled. */
async function sipsDecode(path: string, maxEdge: number): Promise<Sharp | null> {
  if (process.platform !== 'darwin') return null
  const out = join(tmp(), `${process.hrtime.bigint()}.jpg`)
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

/** Video poster via QuickLook on macOS (no bundled codecs). */
async function videoPoster(path: string, maxEdge: number): Promise<Sharp | null> {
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

/** Returns an oriented sharp pipeline for any supported input; throws when no decoder handles it. */
export async function openImage(input: DecodeInput, maxEdge: number): Promise<Sharp> {
  const ext = input.ext.toLowerCase()
  if (input.mt === 'video') {
    const v = await videoPoster(input.path, Math.max(maxEdge, 512))
    if (v) return v
    throw new Error('No video poster decoder available')
  }
  if (input.mt === 'raw') {
    const p = await rawPreview(input)
    if (p) return p
    const s = await sipsDecode(input.path, maxEdge)
    if (s) return s
    throw new Error('RAW without usable embedded preview')
  }
  if (SHARP_DECODABLE[ext]) {
    try {
      const img = sharp(input.path, LIMIT)
      await img.metadata()
      return img.autoOrient()
    } catch (err) {
      const s = await sipsDecode(input.path, maxEdge)
      if (s) return s
      throw err
    }
  }
  const s = await sipsDecode(input.path, maxEdge)
  if (s) return s
  throw new Error(`Unsupported format: ${ext}`)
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

/** Oriented sRGB analysis image (≤ maxEdge), shared by thumbnails, hashes, faces, embeddings. */
export async function analysisImage(input: DecodeInput, maxEdge = 1280): Promise<RgbImage> {
  const img = await openImage(input, maxEdge)
  const { data, info } = await img
    .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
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
  const { data, info } = await fromRgb(a)
    .resize(100, 100, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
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
  const buf = await fromRgb(a)
    .extract({ left, top, width, height })
    .resize(size, size, { fit: 'cover' })
    .webp({ quality: 80 })
    .toBuffer()
  return new Uint8Array(buf)
}

/** 2048-px JPEG preview for the viewer (RAW/HEIC/TIFF/huge files). */
export async function writePreview(input: DecodeInput, out: string, maxEdge = 2560): Promise<{ w: number; h: number; bytes: number }> {
  const img = await openImage(input, maxEdge)
  const info = await img
    .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .jpeg({ quality: 88, mozjpeg: false, chromaSubsampling: '4:4:4' })
    .toFile(out)
  return { w: info.width, h: info.height, bytes: info.size }
}
