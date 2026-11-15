import { z } from 'zod'

/** Pure geometry for face boxes (normalised 0–1, top-left origin). */

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export function iou(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const u = a.w * a.h + b.w * b.h - inter
  return u > 0 ? inter / u : 0
}

/** Map a normalised point of the stored (un-rotated) image into display space for EXIF orientation 1–8. */
export function storedToDisplay(o: number | null, u: number, v: number): [number, number] {
  switch (o) {
    case 2:
      return [1 - u, v]
    case 3:
      return [1 - u, 1 - v]
    case 4:
      return [u, 1 - v]
    case 5:
      return [v, u]
    case 6:
      return [1 - v, u]
    case 7:
      return [1 - v, 1 - u]
    case 8:
      return [v, 1 - u]
    default:
      return [u, v]
  }
}

/** Box measured on the stored pixels → the same region in display space. */
export function boxStoredToDisplay(o: number | null, b: Box): Box {
  const [x1, y1] = storedToDisplay(o, b.x, b.y)
  const [x2, y2] = storedToDisplay(o, b.x + b.w, b.y + b.h)
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

export const isRotated = (o: number | null): boolean => !!o && o > 1 && o <= 8

export const clampBox = (b: Box): Box => {
  const x = Math.min(1, Math.max(0, b.x))
  const y = Math.min(1, Math.max(0, b.y))
  return { x, y, w: Math.max(0, Math.min(1 - x, b.w)), h: Math.max(0, Math.min(1 - y, b.h)) }
}

const AltBoxJson = z.tuple([z.number(), z.number(), z.number(), z.number()])

/**
 * `faces.alt_box`: JSON `[x, y, w, h]` of an imported region's other orientation interpretation (written by seed.ts).
 * null when absent or not four numbers.
 */
export function parseAltBox(json: string | null): Box | null {
  if (!json) return null
  const r = AltBoxJson.safeParse(JSON.parse(json))
  if (!r.success) return null
  const [x, y, w, h] = r.data
  return { x, y, w, h }
}

/**
 * Greedy one-to-one matching of `a` to `b` by IoU (highest first, ties by index), pairs below `min` dropped.
 * Returns [indexA, indexB, iou] triples.
 */
export function matchBoxes(a: Box[], b: Box[], min: number): [number, number, number][] {
  const pairs: [number, number, number][] = []
  a.forEach((x, i) =>
    b.forEach((y, j) => {
      const o = iou(x, y)
      if (o >= min) pairs.push([i, j, o])
    })
  )
  pairs.sort((p, q) => q[2] - p[2] || p[0] - q[0] || p[1] - q[1])
  const ua = new Set<number>()
  const ub = new Set<number>()
  const out: [number, number, number][] = []
  for (const p of pairs) {
    if (ua.has(p[0]) || ub.has(p[1])) continue
    ua.add(p[0])
    ub.add(p[1])
    out.push(p)
  }
  return out
}
