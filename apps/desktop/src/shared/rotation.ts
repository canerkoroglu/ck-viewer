/**
 * User rotation (Photo › Rotate): clockwise quarter turns kept in the catalog (`photos.rotation`) on top of the
 * file's own EXIF orientation. Originals are never modified; the XMP sidecar carries the combined orientation
 * (tiff:Orientation) so Lightroom, darktable and Bridge show the same thing. Pure: shared by Core, Media and tests.
 *
 * Coordinates are normalised 0–1 with a top-left origin, in display space (after the orientation is applied).
 */

export type Rotation = 0 | 90 | 180 | 270

export interface NBox {
  x: number
  y: number
  w: number
  h: number
}

/** Any angle in degrees → the nearest clockwise quarter turn in 0..270. */
export function normRotation(deg: number | null | undefined): Rotation {
  const q = Math.round((deg ?? 0) / 90) % 4
  return (((q + 4) % 4) * 90) as Rotation
}

/** A clockwise quarter turn swaps width and height. */
export const swapsAxes = (r: number | null | undefined): boolean => normRotation(r) % 180 !== 0

// EXIF orientation o as "rotate clockwise by a, then mirror horizontally if f" (the order media/sources.ts orient() uses).
const PARTS: Record<number, readonly [Rotation, boolean]> = {
  1: [0, false],
  2: [0, true],
  3: [180, false],
  4: [180, true],
  5: [90, true],
  6: [90, false],
  7: [270, true],
  8: [270, false]
}

function codeOf(a: Rotation, f: boolean): number {
  for (const [code, [pa, pf]] of Object.entries(PARTS)) if (pa === a && pf === f) return Number(code)
  return 1
}

const validOrientation = (o: number | null | undefined): number => (o && o >= 1 && o <= 8 ? o : 1)

/** EXIF orientation that shows the stored pixels as orientation `o` followed by a clockwise turn of `r`. */
export function composeOrientation(o: number | null | undefined, r: number | null | undefined): number {
  const [a, f] = PARTS[validOrientation(o)]
  const turn = normRotation(r)
  // R(turn) ∘ M^f ∘ R(a): without a mirror the turns add up; through a mirror the turn changes direction.
  return codeOf(normRotation(f ? a - turn : a + turn), f)
}

/** The clockwise turn that takes orientation `from` to `to`; null when they differ by a mirror (not a rotation). */
export function rotationBetween(from: number | null | undefined, to: number | null | undefined): Rotation | null {
  const target = validOrientation(to)
  for (const r of [0, 90, 180, 270] as const) if (composeOrientation(from, r) === target) return r
  return null
}

/** A display-space point after turning the picture clockwise by `r`. */
export function rotatePoint(r: number | null | undefined, u: number, v: number): [number, number] {
  switch (normRotation(r)) {
    case 90:
      return [1 - v, u]
    case 180:
      return [1 - u, 1 - v]
    case 270:
      return [v, 1 - u]
    default:
      return [u, v]
  }
}

/** A display-space box after turning the picture clockwise by `r` (clamped to the unit square). */
export function rotateBox(r: number | null | undefined, b: NBox): NBox {
  const [x1, y1] = rotatePoint(r, b.x, b.y)
  const [x2, y2] = rotatePoint(r, b.x + b.w, b.y + b.h)
  const x = Math.min(1, Math.max(0, Math.min(x1, x2)))
  const y = Math.min(1, Math.max(0, Math.min(y1, y2)))
  return { x, y, w: Math.max(0, Math.min(1 - x, Math.abs(x2 - x1))), h: Math.max(0, Math.min(1 - y, Math.abs(y2 - y1))) }
}

/** Interleaved points `[x0, y0, x1, y1, …]` after turning the picture clockwise by `r`. */
export function rotatePoints(r: number | null | undefined, pts: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i + 1 < pts.length; i += 2) out.push(...rotatePoint(r, pts[i], pts[i + 1]))
  return out
}
