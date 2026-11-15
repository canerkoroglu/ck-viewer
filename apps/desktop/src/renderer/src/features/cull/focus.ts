import type { FocusPhotoDTO } from '@shared/contract/people'

/** Pure geometry and grading for the culling stage: zoom targets, click mapping, sharpness levels. */

/** Normalised image point (0–1). */
export interface Point {
  x: number
  y: number
}

/** Zoom request without a clicked point: aim at the sharpest face, else the centre. */
export const AUTO_ZOOM: Point = { x: -1, y: -1 }

type Face = Pick<FocusPhotoDTO['faces'][number], 'focus' | 'box'>

/** Zoom target: the clicked point, else the sharpest face, else the centre; null when not zoomed. */
export function zoomTarget(zoom: Point | null, faces: readonly Face[] | undefined): Point | null {
  if (!zoom) return null
  if (zoom.x >= 0) return zoom
  const best = faces?.reduce<Face | null>((b, f) => (f.focus !== null && (!b || (b.focus ?? -1) < f.focus) ? f : b), null)
  return best ? { x: best.box.x + best.box.w / 2, y: best.box.y + best.box.h / 2 } : { x: 0.5, y: 0.5 }
}

/**
 * Map a click on an `object-contain` image element (`rect` = its box, `natural` = intrinsic size) to a normalised
 * image point; null when the click falls on the letterbox.
 */
export function containPoint(
  rect: { left: number; top: number; width: number; height: number },
  natural: { w: number; h: number },
  client: Point
): Point | null {
  const iw = natural.w || 1
  const ih = natural.h || 1
  const s = Math.min(rect.width / iw, rect.height / ih)
  const ox = (rect.width - iw * s) / 2
  const oy = (rect.height - ih * s) / 2
  const x = (client.x - rect.left - ox) / (iw * s)
  const y = (client.y - rect.top - oy) / (ih * s)
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null
}

/** Whole-image Laplacian sharpness: not measured, blurry (< 40), soft (< 120) or sharp. */
export type SharpnessLevel = 'none' | 'blurry' | 'soft' | 'sharp'

export function sharpnessLevel(blur: number | null): SharpnessLevel {
  if (blur === null) return 'none'
  return blur < 40 ? 'blurry' : blur < 120 ? 'soft' : 'sharp'
}

/** Tone of a 0–1 focus score bar. */
export function focusTone(v: number): 'ok' | 'warn' | 'err' {
  return v >= 0.75 ? 'ok' : v >= 0.45 ? 'warn' : 'err'
}
