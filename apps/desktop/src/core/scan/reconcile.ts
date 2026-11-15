import { core } from '../ctx'
import { nameKey } from '../util'
import { matchMoves, type Fingerprinted, type MissingFile } from './plan'
import { registerNew } from './register'
import { folderIdsAt, markFileMissing, markFoldersMissing, presentFolderIds, presentPrimaries, unseenPrimaries } from './queries'

/**
 * Post-walk reconciliation: missing sweep limited to visited folders (plus vanished folders on full scans),
 * move detection of deferred new files against it, registration of what is still new, then missing marks.
 */
export async function reconcile(p: {
  rootId: number
  scanId: number
  visited: string[]
  partial: boolean
  deferred: Fingerprinted[]
}): Promise<{ visitedIds: number[]; newIds: number[]; moved: number; missing: number; sweptAt: number }> {
  const visitedIds = folderIdsAt(p.rootId, p.visited)
  const missing: MissingFile[] = unseenPrimaries(p.scanId, visitedIds)
  if (!p.partial) {
    // Folders that disappeared entirely.
    const visitedSet = new Set(visitedIds)
    const gone = presentFolderIds(p.rootId).filter((id) => !visitedSet.has(id))
    markFoldersMissing(gone)
    for (const r of presentPrimaries(gone)) missing.push(r)
  }

  const { moves, stillNew } = matchMoves(p.deferred, missing)
  const relink = core.sql.q(
    `UPDATE files SET folder_id = ?, name = ?, name_fold = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`
  )
  for (const { file: f, id } of moves) relink.run(f.folderId, f.name, nameKey(f.name), f.mtimeMs, f.ctimeMs, f.inode, p.scanId, id)
  const relinked = new Set(moves.map((m) => m.id))
  const newIds = await registerNew(stillNew, p.scanId)

  const sweptAt = Date.now()
  let missingCount = 0
  core.sql.tx(() => {
    for (const m of missing) {
      if (relinked.has(m.id)) continue
      markFileMissing(m.id, sweptAt)
      missingCount++
    }
  })
  return { visitedIds, newIds, moved: moves.length, missing: missingCount, sweptAt }
}
