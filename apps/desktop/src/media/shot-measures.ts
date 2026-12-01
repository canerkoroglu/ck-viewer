/**
 * Pixel measures for burst best-shot scoring (pure; media/shot.ts runs them on the analysis image). All work on an
 * 8-bit luma plane; boxes are in pixels. Values are only meaningful relative to other frames of the same burst
 * (core/stacks/best.ts normalises them within the burst).
 */

export interface PxBox {
  x: number
  y: number
  w: number
  h: number
}

/** Rec. 709 luma of packed RGB. */
export function lumaOf(rgb: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  for (let i = 0, j = 0; i < out.length; i++, j += 3) out[i] = (0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2] + 0.5) | 0
  return out
}

function clampBox(b: PxBox, w: number, h: number): PxBox {
  const x = Math.max(0, Math.min(w, Math.floor(b.x)))
  const y = Math.max(0, Math.min(h, Math.floor(b.y)))
  return { x, y, w: Math.max(0, Math.min(w - x, Math.round(b.w))), h: Math.max(0, Math.min(h - y, Math.round(b.h))) }
}

/** Variance of the 4-neighbour Laplacian inside a box (higher = sharper); 0 for boxes under 3×3 px. */
export function boxSharpness(gray: Uint8Array, w: number, h: number, box: PxBox): number {
  const b = clampBox(box, w, h)
  let sum = 0
  let sum2 = 0
  let n = 0
  for (let y = Math.max(1, b.y); y < Math.min(h - 1, b.y + b.h); y++)
    for (let x = Math.max(1, b.x); x < Math.min(w - 1, b.x + b.w); x++) {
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

/** The central box covering `share` of each side. */
export function centerBox(w: number, h: number, share = 0.5): PxBox {
  return { x: (w * (1 - share)) / 2, y: (h * (1 - share)) / 2, w: w * share, h: h * share }
}

/** Mean of the `top` sharpest tiles of a grid × grid split: the in-focus subject wherever it sits. */
export function peakSharpness(gray: Uint8Array, w: number, h: number, grid = 4, top = 2): number {
  const vals: number[] = []
  for (let gy = 0; gy < grid; gy++)
    for (let gx = 0; gx < grid; gx++) {
      const x0 = Math.floor((gx * w) / grid)
      const y0 = Math.floor((gy * h) / grid)
      vals.push(boxSharpness(gray, w, h, { x: x0, y: y0, w: Math.floor(((gx + 1) * w) / grid) - x0, h: Math.floor(((gy + 1) * h) / grid) - y0 }))
    }
  vals.sort((a, b) => b - a)
  const k = Math.max(1, Math.min(top, vals.length))
  return vals.slice(0, k).reduce((a, b) => a + b, 0) / k
}

/**
 * Directional anisotropy of gradient energy inside a box, 0 (isotropic) … 1 (all energy across one direction).
 * Motion blur removes gradients along the direction of movement, so a shaken frame is more anisotropic than a steady
 * one of the same scene. Energies: squared first differences at 0°, 90° and both diagonals (÷ 2 for the √2 step).
 */
export function motionAnisotropy(gray: Uint8Array, w: number, h: number, box: PxBox): number {
  const b = clampBox(box, w, h)
  let e0 = 0
  let e90 = 0
  let e45 = 0
  let e135 = 0
  for (let y = Math.max(1, b.y); y < Math.min(h - 1, b.y + b.h); y++)
    for (let x = Math.max(1, b.x); x < Math.min(w - 1, b.x + b.w); x++) {
      const i = y * w + x
      const c = gray[i]
      const dx = gray[i + 1] - c
      const dy = gray[i + w] - c
      const d1 = gray[i + w + 1] - c
      const d2 = gray[i + w - 1] - c
      e0 += dx * dx
      e90 += dy * dy
      e45 += (d1 * d1) / 2
      e135 += (d2 * d2) / 2
    }
  const max = Math.max(e0, e90, e45, e135)
  if (max <= 0) return 0
  return 1 - Math.min(e0, e90, e45, e135) / max
}
