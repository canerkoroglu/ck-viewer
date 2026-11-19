import { resizeRgb, type Rgb } from '../clip/preprocess'

/**
 * Florence-2 image preprocessing (preprocessor_config.json of Florence-2-base-ft, CLIPImageProcessor): resize to
 * 768×768 ignoring aspect ratio with PIL-compatible antialiased bicubic resampling (resample=3), rescale 1/255,
 * normalise with the ImageNet mean/std, NCHW float32.
 */

export const FLORENCE_SIZE = 768
export const FLORENCE_MEAN = [0.485, 0.456, 0.406] as const
export const FLORENCE_STD = [0.229, 0.224, 0.225] as const
/** Floats in one `pixel_values` image (3 × 768 × 768). */
export const FLORENCE_PIXELS = 3 * FLORENCE_SIZE * FLORENCE_SIZE

/** Writes `img` as NCHW pixel values into `dst` (length ≥ FLORENCE_PIXELS); returns `dst`. */
export function florencePixels(img: Rgb, dst = new Float32Array(FLORENCE_PIXELS)): Float32Array {
  if (dst.length < FLORENCE_PIXELS) throw new Error('pixel buffer too small')
  const r = resizeRgb(img, FLORENCE_SIZE, FLORENCE_SIZE, 'bicubic')
  const plane = FLORENCE_SIZE * FLORENCE_SIZE
  for (let c = 0; c < 3; c++) {
    // (v / 255 − mean) / std = v · k + b
    const k = 1 / (255 * FLORENCE_STD[c])
    const b = -FLORENCE_MEAN[c] / FLORENCE_STD[c]
    const o = c * plane
    for (let i = 0; i < plane; i++) dst[o + i] = r.data[i * 3 + c] * k + b
  }
  return dst
}
