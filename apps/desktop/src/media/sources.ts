import sharp, { type Sharp } from 'sharp'
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { readFile, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { promisify } from 'node:util'
import { exiftool } from './metadata'
import { log } from '../node/log'
import { composeOrientation } from '@shared/rotation'

/**
 * Pixel sources behind decode.ts routing: per-process temp files, EXIF orientation, the helper's packed-RGB output,
 * and the fallbacks used when ck-imageio is missing or cannot decode a file (RAW embedded previews via ExifTool,
 * `sips`, QuickLook, a neutral video placeholder). Fallbacks return null so the router can try the next one.
 */

const run = promisify(execFile)

/** sharp input options for untrusted files: bounded pixel count, fail on truncation, streaming read. */
export const LIMIT = { limitInputPixels: 400_000_000, failOn: 'truncated' as const, sequentialRead: true }

let tmpRoot: string | null = null
let tmpSeq = 0
function tmp(): string {
  tmpRoot ??= mkdtempSync(join(tmpdir(), 'ck-media-'))
  return tmpRoot
}
export const tmpFile = (ext: string): string => join(tmp(), `${process.pid}-${++tmpSeq}.${ext}`)
export function cleanupTmp(): void {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true })
  tmpRoot = null
}

/** Applies an EXIF orientation (1–8) to a pipeline whose pixels are stored un-rotated. */
export function orient(img: Sharp, o: number | null | undefined): Sharp {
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

/** Largest usable camera preview embedded in a RAW (≥ 320 px wide), oriented; null when none decodes. */
export async function rawPreview(path: string, orientation: number | null | undefined, turn = 0): Promise<Sharp | null> {
  for (const tag of ['JpgFromRaw', 'PreviewImage', 'OtherImage', 'ThumbnailImage'] as const) {
    try {
      const buf = await exiftool().extractBinaryTagToBuffer(tag, path)
      if (!buf || buf.length < 2048) continue
      const meta = await sharp(buf).metadata()
      if (!meta.width || meta.width < 320) continue
      const img = sharp(buf, LIMIT)
      if (meta.orientation && meta.orientation > 1) return turn ? img.autoOrient().rotate(turn) : img.autoOrient()
      return orient(img, composeOrientation(orientation, turn))
    } catch {
      /* tag absent or not a decodable image: try the next one */
    }
  }
  return null
}

/** Fallback when ck-imageio is missing: macOS ImageIO via `sips`. */
export async function sipsDecode(path: string, maxEdge: number): Promise<Sharp | null> {
  if (process.platform !== 'darwin') return null
  const out = tmpFile('jpg')
  try {
    await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', '-Z', String(maxEdge), path, '--out', out], {
      timeout: 60000
    })
    const buf = await readFile(out)
    return sharp(buf, LIMIT).autoOrient()
  } catch (err) {
    log.debug('sips decode failed', { ext: path.slice(path.lastIndexOf('.') + 1), err: String(err) }) // caller reports unsupported
    return null
  } finally {
    rmSync(out, { force: true })
  }
}

/** Fallback when ck-imageio is missing: video poster via QuickLook. */
export async function quickLookPoster(path: string, maxEdge: number): Promise<Sharp | null> {
  if (process.platform !== 'darwin') return null
  const dir = mkdtempSync(join(tmp(), 'ql-'))
  try {
    await run('/usr/bin/qlmanage', ['-t', '-s', String(maxEdge), '-o', dir, path], { timeout: 60000 })
    const f = readdirSync(dir).find((n) => n.startsWith(basename(path)))
    if (!f) return null
    return sharp(await readFile(join(dir, f)), LIMIT)
  } catch {
    return null // no QuickLook generator for this container: the caller shows the placeholder poster
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Reads a packed-RGB file written by the helper into a sharp pipeline (no lossy intermediate); deletes the file. */
export async function rgbFile(path: string, w: number, h: number): Promise<Sharp> {
  try {
    const buf = await readFile(path)
    if (!w || !h || buf.length !== w * h * 3) throw new Error('ck-imageio: truncated RGB output')
    return sharp(buf, { raw: { width: w, height: h, channels: 3 } })
  } finally {
    await rm(path, { force: true })
  }
}

/** Neutral 16:9 tile for videos no installed decoder can open (keeps metadata/playability visible in the grid). */
export function placeholderPoster(): Sharp {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#2a2d33"/>
    <circle cx="320" cy="180" r="54" fill="#3c4048"/><path d="M302 150 L352 180 L302 210 Z" fill="#9aa0aa"/></svg>`
  return sharp(Buffer.from(svg)).flatten({ background: '#2a2d33' })
}
