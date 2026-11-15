/** In-app photo drags (grid / strip tiles → sidebar albums, tags, map): payload is a JSON array of photo ids. */

export const PHOTO_DRAG_TYPE = 'application/x-ck-photos'

/** Photo ids of a `PHOTO_DRAG_TYPE` payload; [] when it is not one (only the app writes this type). */
export function parsePhotoDrag(raw: string): number[] {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    // Not our payload: nothing to drop.
    return []
  }
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []
}

/** Photo ids carried by a drop (`e.dataTransfer`); [] when the drag holds no photos. */
export function readPhotoDrag(dt: { getData(format: string): string }): number[] {
  const raw = dt.getData(PHOTO_DRAG_TYPE)
  return raw ? parsePhotoDrag(raw) : []
}
