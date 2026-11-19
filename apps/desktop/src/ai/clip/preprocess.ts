/**
 * SigLIP image preprocessing (preprocessor_config.json of siglip2-base-patch16-224): resize to 224×224 ignoring
 * aspect ratio with PIL-compatible antialiased bilinear resampling (resample=2), rescale 1/255, normalise with
 * mean = std = 0.5, NCHW float32. Pure TypeScript so it runs anywhere (AI process, tests).
 */

export const SIGLIP_SIZE = 224

export interface Rgb {
  w: number
  h: number
  /** Packed RGB, 3 bytes/pixel. */
  data: Uint8Array
}

interface Coeffs {
  /** First source index per output index. */
  start: Int32Array
  /** Taps per output index. */
  count: Int32Array
  /** Weights, `maxTaps` per output index. */
  w: Float32Array
  maxTaps: number
}

/** PIL resampling filters used by the models' image processors (PIL `Image.BILINEAR` = 2, `Image.BICUBIC` = 3). */
export type ResizeFilter = 'bilinear' | 'bicubic'

const FILTERS: Record<ResizeFilter, { support: number; fn: (x: number) => number }> = {
  bilinear: { support: 1, fn: (x) => (x < 1 ? 1 - x : 0) },
  // PIL bicubic (a = −0.5).
  bicubic: { support: 2, fn: (x) => (x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? ((x - 5) * x + 8) * x * -0.5 + 2 : 0) }
}

/** PIL `precompute_coeffs`: the filter's support widened by the downscale factor (antialiasing). */
function coeffs(inSize: number, outSize: number, filter: ResizeFilter): Coeffs {
  const f = FILTERS[filter]
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = f.support * filterScale
  const maxTaps = Math.ceil(support) * 2 + 1
  const start = new Int32Array(outSize)
  const count = new Int32Array(outSize)
  const w = new Float32Array(outSize * maxTaps)
  for (let o = 0; o < outSize; o++) {
    const center = (o + 0.5) * scale
    const lo = Math.max(0, Math.trunc(center - support + 0.5))
    const hi = Math.min(inSize, Math.trunc(center + support + 0.5))
    const n = hi - lo
    let total = 0
    for (let k = 0; k < n; k++) {
      const x = (k + lo - center + 0.5) / filterScale
      const v = f.fn(Math.abs(x))
      w[o * maxTaps + k] = v
      total += v
    }
    if (total > 0) for (let k = 0; k < n; k++) w[o * maxTaps + k] /= total
    start[o] = lo
    count[o] = n
  }
  return { start, count, w, maxTaps }
}

const clamp8 = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v))

/** Antialiased resize of packed RGB (horizontal pass then vertical, uint8 between passes, as PIL). */
export function resizeRgb(src: Rgb, outW: number, outH: number, filter: ResizeFilter = 'bilinear'): Rgb {
  if (src.w === outW && src.h === outH) return src
  const cx = coeffs(src.w, outW, filter)
  const mid = new Uint8Array(outW * src.h * 3)
  for (let y = 0; y < src.h; y++) {
    const row = y * src.w * 3
    for (let x = 0; x < outW; x++) {
      const s = cx.start[x]
      const n = cx.count[x]
      const wo = x * cx.maxTaps
      let r = 0
      let g = 0
      let b = 0
      for (let k = 0; k < n; k++) {
        const wt = cx.w[wo + k]
        const p = row + (s + k) * 3
        r += src.data[p] * wt
        g += src.data[p + 1] * wt
        b += src.data[p + 2] * wt
      }
      const d = (y * outW + x) * 3
      mid[d] = clamp8(r)
      mid[d + 1] = clamp8(g)
      mid[d + 2] = clamp8(b)
    }
  }
  const cy = coeffs(src.h, outH, filter)
  const out = new Uint8Array(outW * outH * 3)
  for (let y = 0; y < outH; y++) {
    const s = cy.start[y]
    const n = cy.count[y]
    const wo = y * cy.maxTaps
    for (let x = 0; x < outW; x++) {
      let r = 0
      let g = 0
      let b = 0
      for (let k = 0; k < n; k++) {
        const wt = cy.w[wo + k]
        const p = ((s + k) * outW + x) * 3
        r += mid[p] * wt
        g += mid[p + 1] * wt
        b += mid[p + 2] * wt
      }
      const d = (y * outW + x) * 3
      out[d] = clamp8(r)
      out[d + 1] = clamp8(g)
      out[d + 2] = clamp8(b)
    }
  }
  return { w: outW, h: outH, data: out }
}

/**
 * Writes one image as NCHW pixel values into `dst` at `offset` (3·224·224 floats):
 * (v / 255 − 0.5) / 0.5 = v / 127.5 − 1.
 */
export function writePixelValues(img: Rgb, dst: Float32Array, offset = 0): void {
  const r = resizeRgb(img, SIGLIP_SIZE, SIGLIP_SIZE)
  const plane = SIGLIP_SIZE * SIGLIP_SIZE
  for (let i = 0; i < plane; i++) {
    dst[offset + i] = r.data[i * 3] / 127.5 - 1
    dst[offset + plane + i] = r.data[i * 3 + 1] / 127.5 - 1
    dst[offset + 2 * plane + i] = r.data[i * 3 + 2] / 127.5 - 1
  }
}

/** In-place L2 normalisation; returns the input. */
export function l2normalize(v: Float32Array): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  const n = Math.sqrt(s)
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] /= n
  return v
}
