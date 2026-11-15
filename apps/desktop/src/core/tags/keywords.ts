import type { Database } from 'better-sqlite3'
import { fold } from '../util'
import { SEP, cleanSegment, ensureTagPath, parseSynonyms, type TagRow } from './model'

/**
 * XMP/IPTC keyword import (META-02, TAG-07): `hierarchical` ('A|B|C' from lr:HierarchicalSubject /
 * digiKam TagsList) map to tag paths; flat `keywords` (dc:subject / IPTC Keywords) that are not just
 * segments of a hierarchical path map to an existing tag by name or synonym, else a new top-level tag.
 * Rows are written with source 'xmp' and never modify user/import rows.
 */

export interface KeywordPlan {
  paths: string[][]
}

/** Pure mapping of a metadata record's keywords to tag paths (segments). */
export function planKeywords(keywords: string[], hierarchical: string[]): KeywordPlan {
  const paths = new Map<string, string[]>()
  for (const h of hierarchical) {
    const segs = h.split(SEP).map(cleanSegment).filter(Boolean)
    if (segs.length) paths.set(segs.map(fold).join(SEP), segs)
  }
  // Drop paths that are strict prefixes of another path (apps write ancestors alongside leaves).
  const keys = [...paths.keys()]
  for (const k of keys) if (keys.some((o) => o !== k && o.startsWith(k + SEP))) paths.delete(k)
  const covered = new Set<string>()
  for (const segs of paths.values()) for (const s of segs) covered.add(fold(s))
  const out: string[][] = [...paths.values()]
  const flat = new Set<string>()
  for (const k of keywords) {
    const name = cleanSegment(k)
    if (!name || covered.has(fold(name)) || flat.has(fold(name))) continue
    flat.add(fold(name))
    out.push([name])
  }
  return { paths: out }
}

/** Resolve a single flat keyword to an existing tag (name, then synonym), preferring top-level/most used. */
function resolveFlat(db: Database, name: string): number | null {
  const f = fold(name)
  const byName = db
    .prepare<unknown[], number>('SELECT id FROM tags WHERE name_fold = ? ORDER BY (parent_id IS NULL) DESC, photo_count DESC, id LIMIT 1')
    .pluck()
    .get(f)
  if (byName !== undefined) return byName
  const candidates = db.prepare<unknown[], TagRow>(`SELECT * FROM tags WHERE synonyms <> '[]'`).all()
  const hit = candidates.find((t) => parseSynonyms(t.synonyms).some((s) => fold(s) === f))
  return hit?.id ?? null
}

export function tagIdsForPlan(db: Database, plan: KeywordPlan): number[] {
  const ids = new Set<number>()
  for (const segs of plan.paths) {
    if (segs.length === 1) ids.add(resolveFlat(db, segs[0]) ?? ensureTagPath(db, segs, 'imported'))
    else ids.add(ensureTagPath(db, segs, 'imported'))
  }
  return [...ids]
}

/**
 * Apply a record's keywords to a photo. `removeStale` drops earlier xmp-sourced assignments that the
 * sidecar no longer carries (only when the catalog has no unsynced edits for the photo).
 * Returns the number of changed rows.
 */
export function importKeywords(
  db: Database,
  photoId: number,
  keywords: string[],
  hierarchical: string[],
  removeStale: boolean
): { added: number; removed: number } {
  const plan = planKeywords(keywords, hierarchical)
  if (!plan.paths.length && !removeStale) return { added: 0, removed: 0 }
  const ids = tagIdsForPlan(db, plan)
  const now = Date.now()
  // Suggested AI rows are upgraded (the user tagged it elsewhere); accepted/rejected rows are kept as they are.
  const ins = db.prepare(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'xmp', ?)
     ON CONFLICT(photo_id, tag_id) DO UPDATE SET status = 'accepted', source = 'xmp', confidence = NULL WHERE photo_tags.status = 'suggested'`
  )
  let added = 0
  for (const t of ids) added += ins.run(photoId, t, now).changes
  let removed = 0
  if (removeStale) {
    removed = db
      .prepare(
        `DELETE FROM photo_tags WHERE photo_id = ? AND source = 'xmp' AND status = 'accepted'
         AND tag_id NOT IN (SELECT value FROM json_each(?))
         AND tag_id NOT IN (SELECT c.descendant_id FROM tag_closure c JOIN tags a ON a.id = c.ancestor_id WHERE a.exportable = 0)`
      )
      .run(photoId, JSON.stringify(ids)).changes
  }
  return { added, removed }
}
