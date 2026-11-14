import { randomUUID } from 'node:crypto'
import { core } from '../ctx'
import { chunks, fold, qs } from '../util'

/** Catalog bookkeeping for people/faces/clusters: lookups, denormalised counts, covers. */

/** Run `fn` in a transaction, joining the caller's if one is open. */
export function inTx<T>(fn: () => T): T {
  return core.sql.db.inTransaction ? fn() : core.sql.tx(fn)
}

/** Person with this (folded) name, created when missing. */
export function ensurePerson(name: string): number {
  const clean = name.normalize('NFC').trim()
  const hit = core.sql.q('SELECT id FROM people WHERE name_fold = ? ORDER BY hidden, id LIMIT 1').get(fold(clean)) as { id: number } | undefined
  if (hit) return hit.id
  const now = Date.now()
  return Number(
    core.sql
      .q('INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES (?,?,?,?,?)')
      .run(randomUUID(), clean, fold(clean), now, now).lastInsertRowid
  )
}

/**
 * Recompute photos.face_count for the photos and people.face_count / photo_count / cover for the people.
 * Safe inside a caller's transaction (also used by the Lightroom/digiKam importer's undo).
 */
export function refreshFaceCounts(photoIds: number[], personIds: number[]): void {
  inTx(() => {
    const pc = core.sql.q(
      `UPDATE photos SET face_count = (SELECT count(*) FROM faces f WHERE f.photo_id = photos.id AND f.assignment <> 'ignored') WHERE id = ?`
    )
    for (const id of new Set(photoIds)) pc.run(id)
    const upd = core.sql.q(
      `UPDATE people SET
         face_count = (SELECT count(*) FROM faces f WHERE f.person_id = people.id AND f.assignment IN ('confirmed','auto')),
         photo_count = (SELECT count(*) FROM photo_people pp WHERE pp.person_id = people.id),
         cover_face_id = CASE
           WHEN cover_face_id IS NOT NULL AND EXISTS (SELECT 1 FROM faces f WHERE f.id = people.cover_face_id AND f.person_id = people.id
                AND f.assignment IN ('confirmed','auto')) THEN cover_face_id
           ELSE (SELECT f.id FROM faces f WHERE f.person_id = people.id AND f.assignment IN ('confirmed','auto')
                 ORDER BY f.assignment = 'confirmed' DESC, coalesce(f.quality, 0) DESC, f.id LIMIT 1) END,
         updated_at = ?
       WHERE id = ?`
    )
    const now = Date.now()
    for (const id of new Set(personIds)) upd.run(now, id)
  })
  refreshClusters()
}

/** People referenced by faces of these photos (for count refreshes after photo-level changes). */
export function peopleOfPhotos(photoIds: number[]): number[] {
  const out = new Set<number>()
  for (const c of chunks(photoIds)) {
    const rows = core.sql.db
      .prepare(`SELECT DISTINCT person_id AS id FROM faces WHERE photo_id IN (${qs(c.length)}) AND person_id IS NOT NULL`)
      .all(...c) as { id: number }[]
    for (const r of rows) out.add(r.id)
  }
  return [...out]
}

/** Cluster sizes and covers from current membership; empty clusters are removed. */
export function refreshClusters(): void {
  inTx(() => {
    core.sql.db.exec(`
      UPDATE face_clusters SET
        size = (SELECT count(*) FROM faces f WHERE f.cluster_id = face_clusters.id),
        cover_face_id = (SELECT f.id FROM faces f WHERE f.cluster_id = face_clusters.id ORDER BY coalesce(f.quality, 0) DESC, f.id LIMIT 1);
      DELETE FROM face_clusters WHERE size = 0;
    `)
  })
}

export function personName(id: number): string | null {
  return (core.sql.q('SELECT name FROM people WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? null
}
