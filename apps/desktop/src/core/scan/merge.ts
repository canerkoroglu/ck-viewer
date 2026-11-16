import { basename, dirname } from 'node:path'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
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

/** Move `fromFolder`'s files into `toFolder` (same relative path in the parent root). Returns photos made redundant. */
function mergeFiles(fromFolder: number, toFolder: number): number[] {
  const dropped: number[] = []
  const there = new Map(core.sql.all<MergeFileRow>('SELECT id, name, role, photo_id FROM files WHERE folder_id = ?', toFolder).map((r) => [r.name, r]))
  const rev = core.sql.q<{ user_rev: number }>('SELECT user_rev FROM photos WHERE id = ?')
  for (const r of core.sql.all<MergeFileRow>('SELECT id, name, role, photo_id FROM files WHERE folder_id = ?', fromFolder)) {
    const dup = there.get(r.name)
    if (!dup) {
      core.sql.q('UPDATE files SET folder_id = ? WHERE id = ?').run(toFolder, r.id)
      continue
    }
    // Both roots catalogued the same file (catalogs from before this merge existed): keep the photo carrying the
    // user's edits, re-point the other one's files to it and drop the redundant photo.
    core.sql.q('DELETE FROM files WHERE id = ?').run(r.id)
    if (r.role !== 'primary' || dup.role !== 'primary' || !r.photo_id || !dup.photo_id || r.photo_id === dup.photo_id) continue
    const oldRev = rev.get(r.photo_id)?.user_rev ?? 0
    const newRev = rev.get(dup.photo_id)?.user_rev ?? 0
    const [keep, drop] = oldRev === 0 && newRev > 0 ? [dup.photo_id, r.photo_id] : [r.photo_id, dup.photo_id]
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
    const parent = live.filter((p) => r.current_path.startsWith(p.current_path + '/')).sort((a, b) => b.current_path.length - a.current_path.length)[0]
    if (parent) {
      out.push(...mergeNestedRoot(r.id, parent.id, r.current_path.slice(parent.current_path.length + 1)))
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
