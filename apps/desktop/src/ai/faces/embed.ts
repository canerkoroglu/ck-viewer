import { greyRegion, laplacianVariance } from './align'
import type { RgbImage } from './yunet'

/**
 * Face embedders and per-face quality (AI_ARCHITECTURE §3.2–3.3).
 * - SFace (OpenCV FaceRecognizerSF): blobFromImage(aligned, 1, 112×112, mean 0, swapRB=true) → RGB, 0–255, 128-d.
 * - AuraFace / ArcFace family (InsightFace convention): RGB, (x − 127.5) / 127.5, 512-d.
 */

export interface EmbedderSpec {
  id: string
  dim: number
  size: number
  mean: number
  scale: number
}

export const EMBEDDERS: Record<string, EmbedderSpec> = {
  'sface-2021dec': { id: 'sface-2021dec', dim: 128, size: 112, mean: 0, scale: 1 },
  'auraface-v1': { id: 'auraface-v1', dim: 512, size: 112, mean: 127.5, scale: 1 / 127.5 }
}

/** RGB HWC uint8 crops → NCHW float tensor for the given embedder. */
export function toTensor(spec: EmbedderSpec, crops: Uint8Array[]): Float32Array {
  const S = spec.size
  const plane = S * S
  const t = new Float32Array(crops.length * 3 * plane)
  crops.forEach((rgb, n) => {
    const base = n * 3 * plane
    for (let i = 0; i < plane; i++) {
      t[base + i] = (rgb[i * 3] - spec.mean) * spec.scale
      t[base + plane + i] = (rgb[i * 3 + 1] - spec.mean) * spec.scale
      t[base + 2 * plane + i] = (rgb[i * 3 + 2] - spec.mean) * spec.scale
    }
  })
  return t
}

export function l2normalize(v: Float32Array): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  const k = s > 0 ? 1 / Math.sqrt(s) : 0
  for (let i = 0; i < v.length; i++) v[i] *= k
  return v
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export interface FaceQuality {
  /** Inter-ocular distance in analysis-image px. */
  iod: number
  /** |nose offset from eye midpoint| / iod: ~0 frontal, ≥ 0.5 near profile. */
  yaw: number
  /** Laplacian variance of the face box resampled to 128 px (focus measure). */
  sharpness: number
  /** Max Laplacian variance of the two eye regions resampled to 32 px; null when eyes are too small. */
  eyesSharpness: number | null
  /** Eye boxes (normalised to the image) used for the focus-check zoom. */
  eyes: { x: number; y: number; w: number; h: number }[]
  /** 0–1 combined quality used for gating prototypes and cluster seeds. */
  quality: number
}

/** Minimum quality for prototypes / cluster seeds (faces below are stored and shown but don't seed recognition). */
export const QUALITY_GATE = 0.3
export const MIN_IOD_PX = 12

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export function faceQuality(img: RgbImage, box: { x: number; y: number; w: number; h: number }, kps: readonly number[], detScore: number): FaceQuality {
  const [rex, rey, lex, ley, nx] = kps
  const iod = Math.hypot(lex - rex, ley - rey)
  const mid = (rex + lex) / 2
  const yaw = iod > 0 ? Math.abs(nx - mid) / iod : 1
  const g = greyRegion(img, box.x, box.y, Math.max(2, box.w), Math.max(2, box.h), 128, 128)
  const sharpness = laplacianVariance(g, 128, 128)
  const side = Math.max(4, iod * 0.5)
  const eyes: FaceQuality['eyes'] = []
  let eyesSharpness: number | null = null
  for (const [ex, ey] of [
    [rex, rey],
    [lex, ley]
  ]) {
    const x = Math.max(0, ex - side / 2)
    const y = Math.max(0, ey - side / 2)
    eyes.push({ x: x / img.w, y: y / img.h, w: Math.min(side, img.w - x) / img.w, h: Math.min(side, img.h - y) / img.h })
    if (iod >= 10) {
      const v = laplacianVariance(greyRegion(img, x, y, side, side, 32, 32), 32, 32)
      eyesSharpness = eyesSharpness === null ? v : Math.max(eyesSharpness, v)
    }
  }
  const fIod = clamp01((iod - 8) / 16)
  const fYaw = clamp01(1 - Math.max(0, yaw - 0.15) / 0.45)
  const fSharp = 0.25 + 0.75 * clamp01(sharpness / 60)
  const quality = clamp01(Math.min(1, detScore / 0.9)) * fIod * fYaw * fSharp
  return { iod, yaw, sharpness, eyesSharpness, eyes, quality }
}

/**
 * Landmarks for a box without detector landmarks (manual boxes, unmatched imported regions):
 * the ArcFace template scaled into the box, slightly enlarged for typical hand-drawn margins.
 */
export function heuristicLandmarks(box: { x: number; y: number; w: number; h: number }): number[] {
  const s = Math.max(box.w, box.h)
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const k = s / 112
  const out: number[] = []
  for (let i = 0; i < 5; i++) out.push(cx + TEMPLATE_CENTRED[2 * i] * k, cy + TEMPLATE_CENTRED[2 * i + 1] * k)
  return out
}

// ArcFace template relative to the 112×112 crop centre (56, 56) shifted so the box centre sits between eyes and mouth.
const TEMPLATE_CENTRED = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041].map((v, i) =>
  i % 2 === 0 ? (v - 56) * 0.9 : (v - 62) * 0.9
)

