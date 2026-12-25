import { existsSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
import { rm } from 'node:fs/promises'
import type { Sharp } from 'sharp'
import { log } from '../node/log'
import { HelperError, ImageIOHelper } from './imageio'
import { rgbFile, tmpFile } from './sources'

/**
 * Client for `ck-wic.exe` (native/wic): still images sharp can't read, through the codecs of Windows itself (HEIC/HEIF
 * with the Store's HEIF and HEVC extensions, BMP, ICO…). It speaks the protocol of ck-imageio, so the same client class
 * supervises it. It does no RAW, video or Vision, hence its own accessor: `imageio()` stays null on Windows.
 */

export interface WicImage {
  img: Sharp
  width: number
  height: number
  frameCount: number
}

/** Unused for this long, the helper ends: it gives its memory back, and codecs installed meanwhile are found. */
const IDLE_MS = 30_000

let helper: ImageIOHelper | null = null
let running = 0
let idle: ReturnType<typeof setTimeout> | undefined

function binary(): string | null {
  if (process.platform !== 'win32' || !process.env.CK_RESOURCES) return null
  const p = join(process.env.CK_RESOURCES, 'bin', 'ck-wic.exe')
  return existsSync(p) ? p : null
}

export function closeWic(): void {
  clearTimeout(idle)
  helper?.close()
  helper = null
}

/**
 * Oriented sRGB pixels of at most `maxEdge`; null when the helper is missing or can't read the file. Throws a
 * HelperError `nocodec` when Windows lacks the extension that would open it.
 */
export async function wicImage(path: string, maxEdge: number): Promise<WicImage | null> {
  const bin = helper ? helper.bin : binary()
  if (!bin) return null
  helper ??= new ImageIOHelper(bin)
  clearTimeout(idle)
  running++
  const out = tmpFile('rgb')
  try {
    const r = await helper.render({ path: toNamespacedPath(path), out, maxPixel: maxEdge, format: 'rgb' })
    return { img: await rgbFile(out, r.outWidth, r.outHeight), width: r.width, height: r.height, frameCount: r.frameCount }
  } catch (err) {
    await rm(out, { force: true })
    if (!(err instanceof HelperError) || err.code === 'nocodec') throw err
    log.debug('wic decode failed', { code: err.code, err: err.message }) // the caller reports the format as unsupported
    return null
  } finally {
    if (!--running && helper) idle = setTimeout(closeWic, IDLE_MS).unref()
  }
}
