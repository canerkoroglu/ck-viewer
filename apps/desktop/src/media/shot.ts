import { rm } from 'node:fs/promises'
import sharp from 'sharp'
import type { RgbImage } from './decode'
import { HelperError, imageio } from './imageio'
import { boxSharpness, centerBox, lumaOf, motionAnisotropy, peakSharpness } from './shot-measures'
import { tmpFile } from './sources'
import { log } from '../node/log'

/** One Vision face: box normalised (top-left origin), capture quality 0–1, eye height/width ratios, box sharpness. */
export interface ShotFace {
  x: number
  y: number
  w: number
  h: number
  quality: number | null
  leftEye: number | null
  rightEye: number | null
  sharpness: number | null
}

/** Raw burst-scoring measures of one analysis image (stored as photo_shot_signals by Core). */
export interface ShotMeasure {
  center: number
  peak: number
  motion: number
  /** null = Vision unavailable (no helper, or it failed). */
  faces: ShotFace[] | null
}

/** Vision faces of the analysis image via the ck-imageio helper (it reads a temporary JPEG of the same pixels). */
async function visionFaces(a: RgbImage): Promise<Omit<ShotFace, 'sharpness'>[] | null> {
  const h = imageio()
  if (!h) return null
  const path = tmpFile('jpg')
  try {
    await sharp(Buffer.from(a.data.buffer, a.data.byteOffset, a.data.byteLength), { raw: { width: a.w, height: a.h, channels: 3 } })
      .jpeg({ quality: 92 })
      .toFile(path)
    return (await h.faces({ path })).faces
  } catch (err) {
    // Scoring without the face signals is still useful: the burst normalises over what was measured.
    if (!(err instanceof HelperError)) throw err
    log.warn('vision faces unavailable', err.message)
    return null
  } finally {
    await rm(path, { force: true })
  }
}

/** Centre / peak sharpness, motion anisotropy and Vision faces (with their box sharpness) of an analysis image. */
export async function shotMeasure(a: RgbImage): Promise<ShotMeasure> {
  const gray = lumaOf(a.data, a.w, a.h)
  const center = centerBox(a.w, a.h)
  const faces = await visionFaces(a)
  return {
    center: boxSharpness(gray, a.w, a.h, center),
    peak: peakSharpness(gray, a.w, a.h),
    motion: motionAnisotropy(gray, a.w, a.h, center),
    faces:
      faces?.map((f) => ({
        ...f,
        sharpness: f.w * a.w >= 8 && f.h * a.h >= 8 ? boxSharpness(gray, a.w, a.h, { x: f.x * a.w, y: f.y * a.h, w: f.w * a.w, h: f.h * a.h }) : null
      })) ?? null
  }
}
