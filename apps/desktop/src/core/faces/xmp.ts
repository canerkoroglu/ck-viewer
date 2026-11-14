import { core } from '../ctx'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { markXmpDirty, registerXmpContributor } from '../xmp/sync'

/**
 * Opt-in export of named faces as MWG face regions (XMP-mwg-rs RegionInfo) into the photo's sidecar, written by the
 * XMP sync task in the same sidecar write (only under the sidecar write policy). Areas are centre-based, normalised,
 * in display orientation — the interpretation our importer tries first.
 */

interface Row {
  x: number
  y: number
  w: number
  h: number
  name: string
}

export function initFaceXmp(): void {
  registerXmpContributor((photoId) => {
    if (!setting('faces.writeXmpRegions')) return null
    const rows = core.sql
      .q(
        `SELECT f.x, f.y, f.w, f.h, pe.name FROM faces f JOIN people pe ON pe.id = f.person_id
         WHERE f.photo_id = ? AND f.assignment = 'confirmed' ORDER BY f.x, f.id`
      )
      .all(photoId) as Row[]
    if (!rows.length) return null
    const dims = core.sql.q('SELECT width, height FROM photos WHERE id = ?').get(photoId) as { width: number | null; height: number | null } | undefined
    return {
      RegionInfo: {
        ...(dims?.width && dims.height ? { AppliedToDimensions: { W: dims.width, H: dims.height, Unit: 'pixel' } } : {}),
        RegionList: rows.map((r) => ({
          Name: r.name,
          Type: 'Face',
          Area: { X: round(r.x + r.w / 2), Y: round(r.y + r.h / 2), W: round(r.w), H: round(r.h), Unit: 'normalized' }
        }))
      }
    }
  })
}

const round = (n: number) => Math.round(n * 1e6) / 1e6

/** Queue sidecar writes for photos whose named faces changed (no-op when region export is off). */
export function faceRegionsChanged(photoIds: number[]): void {
  if (!setting('faces.writeXmpRegions') || !photoIds.length) return
  markXmpDirty([...new Set(photoIds)])
}

/** Photos that currently have named faces (for enabling export on an existing library). */
export function photosWithNamedFaces(): number[] {
  return (core.sql.q(`SELECT DISTINCT photo_id AS id FROM faces WHERE assignment = 'confirmed' AND person_id IS NOT NULL`).all() as { id: number }[]).map(
    (r) => r.id
  )
}

/** Photos of the given faces. */
export function photosOfFaces(faceIds: number[]): number[] {
  const out = new Set<number>()
  for (const c of chunks(faceIds)) {
    for (const r of core.sql.db.prepare(`SELECT DISTINCT photo_id AS id FROM faces WHERE id IN (${qs(c.length)})`).all(...c) as { id: number }[]) out.add(r.id)
  }
  return [...out]
}
