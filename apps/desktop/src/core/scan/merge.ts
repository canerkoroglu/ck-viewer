import { basename, dirname } from 'node:path'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import { isInside, relInside } from '../../node/volumes'
import { refreshFaceCounts } from '../faces/people'
import { folderIdAt } from './queries'

/**
 * Nested-root merge (LIB-05): adding a parent of an existing root moves the child's folders (and with them its
 * files rows, so photo ids, ratings, tags, faces and albums) into the parent root, then deletes the child root.
 * The parent's first scan then sees those files as already catalogued instead of registering duplicates.
 */

interface FolderRow {
  id: number
  rel_path: string
}

interface MergeFileRow {
  id: number
  name: string
  role: string
  photo_id: number | null
}

interface UserFieldsRow {
  rating: number
  color_label: string | null
  flag: string | null
  favorite: number
  title: string | null
  caption: string | null
  creator: string | null
  copyright: string | null
  taken_local: number | null
  taken_offset_min: number | null
  taken_source: string | null
  last_viewed_at: number | null
  user_rev: number
}

/**
 * How much user work hangs on a photo: edited fields plus albums, user tags and tag decisions, named or
 * hand-drawn faces, custom labels, stack opt-out, a manual location and reviewed AI descriptions.
 * (Album membership and face naming never bump `user_rev`, so it can't decide on its own.)
 */
function userDataScore(id: number): number {
  return (
    core.sql.val(
      `SELECT (rating > 0) + (color_label IS NOT NULL) + (flag IS NOT NULL) + favorite + (coalesce(title, '') <> '') + (coalesce(caption, '') <> '')
         + (coalesce(taken_source, '') = 'user')
         + (SELECT count(*) FROM album_photos WHERE photo_id = p.id)
         + (SELECT count(*) FROM photo_tags WHERE photo_id = p.id AND (source = 'user' OR status <> 'suggested' AND source LIKE 'ai_%'))
         + (SELECT count(*) FROM faces WHERE photo_id = p.id AND (assignment IN ('confirmed', 'ignored') OR source = 'manual'))
         + (SELECT count(*) FROM photo_custom_labels WHERE photo_id = p.id)
         + (SELECT count(*) FROM stack_optout WHERE photo_id = p.id)
         + (SELECT count(*) FROM photo_location WHERE photo_id = p.id AND source = 'manual')
         + (SELECT count(*) FROM ai_descriptions WHERE photo_id = p.id AND status <> 'suggested')
       FROM photos p WHERE p.id = ?`,
      id
    ) ?? 0
  )
}

const reviewedFaces = (id: number): number =>
  core.sql.val(`SELECT count(*) FROM faces WHERE photo_id = ? AND (person_id IS NOT NULL OR assignment = 'ignored' OR source = 'manual')`, id) ?? 0

/**
 * Fold photo `drop` (a second catalog entry for the same file) into `keep` before `drop` is deleted, so the delete's
 * cascade loses nothing: `keep`'s values win, `drop`'s fill what `keep` lacks. Callers run it inside their transaction
 * (nested-root merge, Locate File onto a path another catalog entry occupies).
 */
export function absorbPhoto(keep: number, drop: number): void {
  const k = core.sql.get<UserFieldsRow>('SELECT * FROM photos WHERE id = ?', keep)
  const d = core.sql.get<UserFieldsRow>('SELECT * FROM photos WHERE id = ?', drop)
  if (!k || !d) return
  const text = (a: string | null, b: string | null) => (a ? a : b || a)
  const userDate = d.taken_source === 'user' && k.taken_source !== 'user'
  const merged: Omit<UserFieldsRow, 'user_rev'> = {
    rating: k.rating || d.rating,
    color_label: k.color_label ?? d.color_label,
    flag: k.flag ?? d.flag,
    favorite: k.favorite || d.favorite,
    title: text(k.title, d.title),
    caption: text(k.caption, d.caption),
    creator: text(k.creator, d.creator),
    copyright: text(k.copyright, d.copyright),
    taken_local: userDate ? d.taken_local : k.taken_local,
    taken_offset_min: userDate ? d.taken_offset_min : k.taken_offset_min,
    taken_source: userDate ? d.taken_source : k.taken_source,
    last_viewed_at: Math.max(k.last_viewed_at ?? 0, d.last_viewed_at ?? 0) || null
  }
  let adopted = (Object.keys(merged) as (keyof typeof merged)[]).some((f) => f !== 'last_viewed_at' && merged[f] !== k[f])

  const move = (sql: string) => core.sql.q(sql).run(keep, drop).changes
  move('UPDATE OR IGNORE album_photos SET photo_id = ? WHERE photo_id = ?')
  // A tag the user accepted on either copy stays accepted.
  core.sql
    .q(
      `DELETE FROM photo_tags WHERE photo_id = ? AND status <> 'accepted' AND tag_id IN (SELECT tag_id FROM photo_tags WHERE photo_id = ? AND status = 'accepted')`
    )
    .run(keep, drop)
  if (move('UPDATE OR IGNORE photo_tags SET photo_id = ? WHERE photo_id = ?')) adopted = true
  move('UPDATE OR IGNORE photo_custom_labels SET photo_id = ? WHERE photo_id = ?')
  move('UPDATE OR IGNORE stack_optout SET photo_id = ? WHERE photo_id = ?')
  core.sql
    .q('UPDATE ai_descriptions SET photo_id = ? WHERE photo_id = ? AND kind NOT IN (SELECT kind FROM ai_descriptions WHERE photo_id = ?)')
    .run(keep, drop, keep)
  move('UPDATE metadata_journal SET photo_id = ? WHERE photo_id = ?')
  move('UPDATE albums SET cover_photo_id = ? WHERE cover_photo_id = ?')

  // Both copies were detected from the same file, so their faces are the same faces: keep one set, the one with more
  // of the user's naming. photo_people follows faces (triggers fire on person/assignment changes, not photo moves).
  const persons = core.sql.col<number>('SELECT DISTINCT person_id FROM faces WHERE photo_id IN (?, ?) AND person_id IS NOT NULL', keep, drop)
  const keepFaces = core.sql.val('SELECT count(*) FROM faces WHERE photo_id = ?', keep) ?? 0
  if (!keepFaces || reviewedFaces(drop) > reviewedFaces(keep)) {
    core.sql.q('DELETE FROM faces WHERE photo_id = ?').run(keep)
    move('UPDATE faces SET photo_id = ? WHERE photo_id = ?')
    move('UPDATE OR IGNORE photo_people SET photo_id = ? WHERE photo_id = ?')
  } else core.sql.q('DELETE FROM faces WHERE photo_id = ?').run(drop)
  refreshFaceCounts([keep], persons)

  // A manual location beats a read one; any location beats none.
  const loc = core.sql.q<{ source: string; lat: number; lon: number }>('SELECT source, lat, lon FROM photo_location WHERE photo_id = ?')
  const kl = loc.get(keep)
  const dl = loc.get(drop)
  if (dl && (!kl || (dl.source === 'manual' && kl.source !== 'manual'))) {
    core.sql.q('DELETE FROM photo_location WHERE photo_id = ?').run(keep)
    core.sql.q('DELETE FROM photo_geo WHERE photo_id = ?').run(keep)
    move('UPDATE photo_location SET photo_id = ? WHERE photo_id = ?')
    core.sql.q('INSERT INTO photo_geo(photo_id, min_lat, max_lat, min_lon, max_lon) VALUES (?,?,?,?,?)').run(keep, dl.lat, dl.lat, dl.lon, dl.lon)
    core.sql.q('UPDATE photos SET has_gps = 1 WHERE id = ?').run(keep)
    if (dl.source === 'manual') adopted = true
  }

  core.sql
    .q(
      `UPDATE photos SET rating = ?, color_label = ?, flag = ?, favorite = ?, title = ?, caption = ?, creator = ?, copyright = ?,
         taken_local = ?, taken_offset_min = ?, taken_source = ?, last_viewed_at = ?, user_rev = ?, updated_at = ? WHERE id = ?`
    )
    .run(
      merged.rating,
      merged.color_label,
      merged.flag,
      merged.favorite,
      merged.title,
      merged.caption,
      merged.creator,
      merged.copyright,
      merged.taken_local,
      merged.taken_offset_min,
      merged.taken_source,
      merged.last_viewed_at,
      // Adopted edits are new to `keep`'s sidecar: a revision above both makes the XMP sync write them.
      adopted ? Math.max(k.user_rev, d.user_rev) + 1 : k.user_rev,
      Date.now(),
      keep
    )
  core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)').run(keep)
}

/** Move `fromFolder`'s files into `toFolder` (same relative path in the parent root). Returns photos made redundant. */
function mergeFiles(fromFolder: number, toFolder: number): number[] {
  const dropped: number[] = []
  const there = new Map(core.sql.all<MergeFileRow>('SELECT id, name, role, photo_id FROM files WHERE folder_id = ?', toFolder).map((r) => [r.name, r]))
  for (const r of core.sql.all<MergeFileRow>('SELECT id, name, role, photo_id FROM files WHERE folder_id = ?', fromFolder)) {
    const dup = there.get(r.name)
    if (!dup) {
      core.sql.q('UPDATE files SET folder_id = ? WHERE id = ?').run(toFolder, r.id)
      continue
    }
    // Both roots catalogued the same file (catalogs from before this merge existed): keep the photo carrying more of
    // the user's work (the nested root's on a tie), fold the other one's data into it and drop it.
    core.sql.q('DELETE FROM files WHERE id = ?').run(r.id)
    if (r.role !== 'primary' || dup.role !== 'primary' || !r.photo_id || !dup.photo_id || r.photo_id === dup.photo_id) continue
    const [keep, drop] = userDataScore(dup.photo_id) > userDataScore(r.photo_id) ? [dup.photo_id, r.photo_id] : [r.photo_id, dup.photo_id]
    absorbPhoto(keep, drop)
    core.sql.q('UPDATE files SET photo_id = ? WHERE photo_id = ?').run(keep, drop)
    dropped.push(drop)
  }
  return dropped
}

/** Merge root `childId` (at `prefix` below the parent root's path) into `parentId`. Returns removed photo ids. */
export function mergeNestedRoot(childId: number, parentId: number, prefix: string): number[] {
  const dropped: number[] = []
  core.sql.tx(() => {
    const folders = core.sql.all<FolderRow>('SELECT id, rel_path FROM folders WHERE root_id = ? ORDER BY length(rel_path), rel_path', childId)
    const reparent = core.sql.q('UPDATE folders SET parent_id = ? WHERE parent_id = ?')
    for (const f of folders) {
      const target = f.rel_path ? `${prefix}/${f.rel_path}` : prefix
      const existing = folderIdAt(parentId, target)
      if (existing === undefined) {
        core.sql.q('UPDATE folders SET root_id = ?, rel_path = ?, name = ? WHERE id = ?').run(parentId, target, basename(target), f.id)
        continue
      }
      dropped.push(...mergeFiles(f.id, existing))
      reparent.run(existing, f.id)
      core.sql.q('DELETE FROM folders WHERE id = ?').run(f.id)
    }
    // The child's top folder hangs below the parent's folder for `dirname(prefix)` once the parent scan creates it.
    const top = folderIdAt(parentId, prefix)
    const up = dirname(prefix)
    if (top !== undefined) core.sql.q('UPDATE folders SET parent_id = ? WHERE id = ?').run(folderIdAt(parentId, up === '.' ? '' : up) ?? null, top)
    for (const c of chunks(dropped)) core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
    core.sql.q('DELETE FROM roots WHERE id = ?').run(childId)
  })
  for (const c of chunks(dropped)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
  return dropped
}

interface RootPathRow {
  id: number
  current_path: string
}

/**
 * Repair catalogs where an earlier version marked nested roots 'removed' and let the parent register duplicates:
 * merge each into its live parent root, or (parent removed meanwhile) drop it like `library.removeRoot`.
 * Returns removed photo ids.
 */
export function repairRemovedRoots(): number[] {
  const removed = core.sql.all<RootPathRow>(`SELECT id, current_path FROM roots WHERE status = 'removed'`)
  if (!removed.length) return []
  const live = core.sql.all<RootPathRow>(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)
  const out: number[] = []
  for (const r of removed) {
    const parent = live.filter((p) => isInside(p.current_path, r.current_path)).sort((a, b) => b.current_path.length - a.current_path.length)[0]
    if (parent) {
      out.push(...mergeNestedRoot(r.id, parent.id, relInside(parent.current_path, r.current_path) ?? ''))
      continue
    }
    const ids = core.sql.col<number>(
      `SELECT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id WHERE d.root_id = ? AND f.role = 'primary' AND f.photo_id IS NOT NULL`,
      r.id
    )
    core.sql.tx(() => {
      for (const c of chunks(ids)) core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
      core.sql.q('DELETE FROM roots WHERE id = ?').run(r.id)
    })
    for (const c of chunks(ids)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
    out.push(...ids)
  }
  log.info('repaired removed library roots', { roots: removed.length, photosRemoved: out.length })
  return out
}
