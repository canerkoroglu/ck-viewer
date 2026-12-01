import { composeOrientation } from '@shared/rotation'
import { core } from '../ctx'
import { enqueue } from '../scheduler'
import { boxStoredToDisplay, clampBox, iou, isRotated, parseAltBox, type Box } from './geom'
import { ensurePerson, inTx, refreshFaceCounts } from './people'
import { announce } from './notify'

export { refreshFaceCounts } from './people'

/**
 * Named-face seeding from imported regions (after-tasks #1): MWG / Microsoft Photo / ACDSee XMP regions (via the
 * metadata hook) and Lightroom / digiKam catalogs (importer slice) become `faces` rows with source 'xmp_mwg',
 * assignment 'confirmed' and a person found/created by folded name. When the detector runs on the photo it merges
 * with these rows (see pipeline.ts), so imported names seed prototypes and recognition across the library.
 */

export interface SeedRegion {
  name: string | null
  x: number
  y: number
  w: number
  h: number
}

interface FaceRow extends Box {
  id: number
  alt_box: string | null
  assignment: string
  person_id: number | null
  imported_name: string | null
}

const DEDUPE_IOU = 0.3

/**
 * Seed faces for one photo. Regions are top-left normalised in display orientation. Idempotent: a region that
 * overlaps an existing face is merged into it (filling the name unless the user already decided otherwise).
 * Synchronous; joins the caller's transaction if one is open. Re-runs the face task for the photo afterwards.
 */
export function seedNamedFaces(photoId: number, regions: SeedRegion[]): void {
  const clean = regions.map((r) => ({ ...clampBox(r), name: r.name?.normalize('NFC').trim() || null })).filter((r) => r.w > 0.002 && r.h > 0.002)
  if (!clean.length) return
  const p = core.sql.get<{ orientation: number | null; rotation: number }>('SELECT orientation, rotation FROM photos WHERE id = ?', photoId)
  if (!p) return
  // CK's display orientation: the file's own plus Photo › Rotate.
  const photo = { orientation: composeOrientation(p.orientation, p.rotation) }
  const persons = new Set<number>()
  let changed = false
  inTx(() => {
    const existing = core.sql.all<FaceRow>('SELECT id, x, y, w, h, alt_box, assignment, person_id, imported_name FROM faces WHERE photo_id = ?', photoId)
    const now = Date.now()
    const rejected = core.sql.q('SELECT 1 FROM face_rejections WHERE face_id = ? AND person_id = ?')
    for (const r of clean) {
      const alt = isRotated(photo.orientation) ? boxStoredToDisplay(photo.orientation, r) : null
      let best: FaceRow | null = null
      let bestIou = DEDUPE_IOU
      for (const f of existing) {
        const altF = parseAltBox(f.alt_box)
        const cands: Box[] = altF ? [f, altF] : [f]
        const o = Math.max(...cands.flatMap((c) => [iou(c, r), alt ? iou(c, alt) : 0]))
        if (o > bestIou) {
          bestIou = o
          best = f
        }
      }
      const personId = r.name ? ensurePerson(r.name) : null
      if (best) {
        if (personId === null || best.person_id === personId) continue
        if (best.assignment === 'confirmed' || best.assignment === 'ignored' || rejected.get(best.id, personId)) {
          if (!best.imported_name) core.sql.q('UPDATE faces SET imported_name = ?, updated_at = ? WHERE id = ?').run(r.name, now, best.id)
          continue
        }
        if (best.person_id) persons.add(best.person_id)
        core.sql
          .q(
            `UPDATE faces SET person_id = ?, assignment = 'confirmed', suggested_person_id = NULL, match_score = NULL, cluster_id = NULL,
               imported_name = ?, updated_at = ? WHERE id = ?`
          )
          .run(personId, r.name, now, best.id)
        persons.add(personId)
        best.person_id = personId
        best.assignment = 'confirmed'
        changed = true
        continue
      }
      const id = Number(
        core.sql
          .q(
            `INSERT INTO faces(photo_id, x, y, w, h, source, person_id, assignment, imported_name, alt_box, created_at, updated_at)
             VALUES (?,?,?,?,?, 'xmp_mwg', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            photoId,
            r.x,
            r.y,
            r.w,
            r.h,
            personId,
            personId ? 'confirmed' : 'none',
            r.name,
            alt ? JSON.stringify([alt.x, alt.y, alt.w, alt.h]) : null,
            now,
            now
          ).lastInsertRowid
      )
      existing.push({
        id,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        alt_box: null,
        assignment: personId ? 'confirmed' : 'none',
        person_id: personId,
        imported_name: r.name
      })
      if (personId) persons.add(personId)
      changed = true
    }
    if (changed) refreshFaceCounts([photoId], [...persons])
  })
  if (!changed) return
  // After the caller's transaction commits: merge with detections + embed (prototypes follow from the task).
  setImmediate(() => {
    enqueue('faces', [photoId], true)
    announce()
  })
}
