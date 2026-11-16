/**
 * Exposure quality (AI-03) from the luminance histogram of a decoded image: clipped shadows / highlights weighted by
 * how dark / bright the frame is overall, so a black backdrop behind a lit subject or a correctly exposed snow scene
 * is not flagged, while a frame that is mostly crushed to black or blown to white is. Computed by the media process
 * at render time (stored as photos.exposure_under / exposure_over); the cut-off is shared with the rule compiler.
 */

export interface Exposure {
  /** 0–1 underexposure severity. */
  under: number
  /** 0–1 overexposure severity. */
  over: number
}

/**
 * Severity at or above which a photo counts as under- / overexposed (`is:underexposed`, rule `exposure_quality`).
 * The two are mutually exclusive: underexposure needs a mean luma below 0.5, overexposure one above.
 */
export const EXPOSURE_FLAG = 0.5

/** Luma (Rec. 709, 0–255) at or below which a pixel counts as clipped shadow, and at or above which as blown highlight. */
const SHADOW = 16
const HIGHLIGHT = 245
/** At most this many pixels are sampled (an even grid over the frame). */
const MAX_SAMPLES = 262_144

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

/** Exposure severities of interleaved 8-bit pixels (`channels` ≥ 3, RGB first). */
export function exposureOf(data: Uint8Array, w: number, h: number, channels: number): Exposure {
  const step = Math.max(1, Math.ceil(Math.sqrt((w * h) / MAX_SAMPLES)))
  let n = 0
  let dark = 0
  let bright = 0
  let sum = 0
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * channels
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
      if (l <= SHADOW) dark++
      else if (l >= HIGHLIGHT) bright++
      sum += l
      n++
    }
  if (!n) return { under: 0, over: 0 }
  const mean = sum / n / 255
  // Full severity at 40 % crushed shadows with a mean ≤ 0.2, or 25 % blown highlights with a mean ≥ 0.75.
  const under = clamp01(dark / n / 0.4) * clamp01((0.5 - mean) / 0.3)
  const over = clamp01(bright / n / 0.25) * clamp01((mean - 0.5) / 0.25)
  return { under: Math.round(under * 1000) / 1000, over: Math.round(over * 1000) / 1000 }
}
