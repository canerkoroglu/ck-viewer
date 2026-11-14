import type { RgbImage } from './yunet'

/**
 * Face alignment (AI_ARCHITECTURE §3.3): 4-DOF similarity transform (Umeyama, no reflection) from the 5 detected
 * landmarks to the ArcFace 112×112 template, then a bilinear inverse warp. Also crop sharpness helpers.
 */

export const ARCFACE_TEMPLATE: readonly number[] = [
  38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041
]

/** 2×3 affine [a, -b, tx; b, a, ty] mapping src → dst. */
export interface Similarity {
  a: number
  b: number
  tx: number
  ty: number
}

/**
 * Least-squares similarity src → dst (Umeyama 1991 restricted to rotation+uniform scale+translation).
 * For 2-D point sets the optimum has the closed form a = Σ(x·u + y·v)/Σ|p|², b = Σ(x·v − y·u)/Σ|p|² on centred coordinates.
 */
export function umeyama(src: readonly number[], dst: readonly number[]): Similarity {
  const n = src.length / 2
  let msx = 0
  let msy = 0
  let mdx = 0
  let mdy = 0
  for (let i = 0; i < n; i++) {
    msx += src[2 * i]
    msy += src[2 * i + 1]
    mdx += dst[2 * i]
    mdy += dst[2 * i + 1]
  }
  msx /= n
  msy /= n
  mdx /= n
  mdy /= n
  let num1 = 0
  let num2 = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    const x = src[2 * i] - msx
    const y = src[2 * i + 1] - msy
    const u = dst[2 * i] - mdx
    const v = dst[2 * i + 1] - mdy
    num1 += x * u + y * v
    num2 += x * v - y * u
    den += x * x + y * y
  }
  if (den < 1e-9) return { a: 1, b: 0, tx: mdx - msx, ty: mdy - msy }
  const a = num1 / den
  const b = num2 / den
  return { a, b, tx: mdx - (a * msx - b * msy), ty: mdy - (b * msx + a * msy) }
}

export function applySim(m: Similarity, x: number, y: number): [number, number] {
  return [m.a * x - m.b * y + m.tx, m.b * x + m.a * y + m.ty]
}

/** Warp the source so that the transform maps it into a size×size RGB crop (bilinear; outside = 0, like warpAffine). */
export function warp(img: RgbImage, m: Similarity, size = 112): Uint8Array {
  const out = new Uint8Array(size * size * 3)
  const det = m.a * m.a + m.b * m.b
  // Inverse of [a -b; b a] is [a b; -b a] / det.
  const ia = m.a / det
  const ib = m.b / det
  const W = img.w
  const H = img.h
  const s = img.data
  for (let v = 0; v < size; v++) {
    for (let u = 0; u < size; u++) {
      const du = u - m.tx
      const dv = v - m.ty
      const x = ia * du + ib * dv
      const y = -ib * du + ia * dv
      const o = (v * size + u) * 3
      if (x < -1 || y < -1 || x > W || y > H) continue
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      const ax = x - x0
      const ay = y - y0
      const w00 = (1 - ax) * (1 - ay)
      const w01 = ax * (1 - ay)
      const w10 = (1 - ax) * ay
      const w11 = ax * ay
      // Out-of-image taps contribute 0 (border constant, like warpAffine's default).
      const inX0 = x0 >= 0 && x0 < W
      const inX1 = x0 + 1 >= 0 && x0 + 1 < W
      const inY0 = y0 >= 0 && y0 < H
      const inY1 = y0 + 1 >= 0 && y0 + 1 < H
      const o00 = inX0 && inY0 ? (y0 * W + x0) * 3 : -1
      const o01 = inX1 && inY0 ? (y0 * W + x0 + 1) * 3 : -1
      const o10 = inX0 && inY1 ? ((y0 + 1) * W + x0) * 3 : -1
      const o11 = inX1 && inY1 ? ((y0 + 1) * W + x0 + 1) * 3 : -1
      for (let c = 0; c < 3; c++) {
        const val =
          (o00 >= 0 ? s[o00 + c] * w00 : 0) + (o01 >= 0 ? s[o01 + c] * w01 : 0) + (o10 >= 0 ? s[o10 + c] * w10 : 0) + (o11 >= 0 ? s[o11 + c] * w11 : 0)
        out[o + c] = Math.round(val)
      }
    }
  }
  return out
}

export function alignFace(img: RgbImage, kps: readonly number[], size = 112): Uint8Array {
  const tpl = size === 112 ? ARCFACE_TEMPLATE : ARCFACE_TEMPLATE.map((v) => (v * size) / 112)
  return warp(img, umeyama(kps, tpl), size)
}

/** Horizontal mirror of a square RGB crop. */
export function flipRgb(rgb: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(rgb.length)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const a = (y * size + x) * 3
      const b = (y * size + (size - 1 - x)) * 3
      out[a] = rgb[b]
      out[a + 1] = rgb[b + 1]
      out[a + 2] = rgb[b + 2]
    }
  return out
}

/** Grey resample of a source-pixel rectangle to tw×th (bilinear; area pre-averaging is unnecessary at these scales). */
export function greyRegion(img: RgbImage, x: number, y: number, w: number, h: number, tw: number, th: number): Float32Array {
  const out = new Float32Array(tw * th)
  const W = img.w
  const H = img.h
  for (let j = 0; j < th; j++) {
    const fy = Math.max(0, Math.min(H - 1, y + ((j + 0.5) * h) / th - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(H - 1, y0 + 1)
    const ay = fy - y0
    for (let i = 0; i < tw; i++) {
      const fx = Math.max(0, Math.min(W - 1, x + ((i + 0.5) * w) / tw - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(W - 1, x0 + 1)
      const ax = fx - x0
      const d = img.data
      const o00 = (y0 * W + x0) * 3
      const o01 = (y0 * W + x1) * 3
      const o10 = (y1 * W + x0) * 3
      const o11 = (y1 * W + x1) * 3
      const g00 = 0.299 * d[o00] + 0.587 * d[o00 + 1] + 0.114 * d[o00 + 2]
      const g01 = 0.299 * d[o01] + 0.587 * d[o01 + 1] + 0.114 * d[o01 + 2]
      const g10 = 0.299 * d[o10] + 0.587 * d[o10 + 1] + 0.114 * d[o10 + 2]
      const g11 = 0.299 * d[o11] + 0.587 * d[o11 + 1] + 0.114 * d[o11 + 2]
      out[j * tw + i] = (g00 * (1 - ax) + g01 * ax) * (1 - ay) + (g10 * (1 - ax) + g11 * ax) * ay
    }
  }
  return out
}

/** Variance of the 4-neighbour Laplacian (classic focus measure). */
export function laplacianVariance(g: Float32Array, w: number, h: number): number {
  let sum = 0
  let sq = 0
  let n = 0
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const l = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i]
      sum += l
      sq += l * l
      n++
    }
  if (!n) return 0
  const m = sum / n
  return sq / n - m * m
}
