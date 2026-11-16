import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { core } from '../ctx'
import { nameKey } from '../util'
import { matchMoves, type Fingerprinted, type MissingFile } from './plan'
import { registerNew } from './register'
import { contentTwins, folderIdsAt, markFileMissing, markFoldersMissing, presentFolderIds, presentPrimaries, unseenPrimaries } from './queries'

/**
 * Post-walk reconciliation: missing sweep limited to visited folders (plus vanished folders on full scans),
 * move detection of deferred new files against it and against same-content files elsewhere in the catalog
 * (already missing, or gone from another folder/root this scan did not visit), registration of what is still new,
 * then missing marks.
 */
export async function reconcile(p: {
  rootId: number
  scanId: number
  visited: string[]
  partial: boolean
  deferred: Fingerprinted[]
}): Promise<{ visitedIds: number[]; newIds: number[]; moved: number; missing: number; sweptAt: number; otherRoots: number[] }> {
  const visitedIds = folderIdsAt(p.rootId, p.visited)
  const missing: MissingFile[] = unseenPrimaries(p.scanId, visitedIds)
  if (!p.partial) {
    // Folders that disappeared entirely.
    const visitedSet = new Set(visitedIds)
    const gone = presentFolderIds(p.rootId).filter((id) => !visitedSet.has(id))
    markFoldersMissing(gone)
    for (const r of presentPrimaries(gone)) missing.push(r)
  }
  const elsewhere = await twinsElsewhere(p.deferred, p.scanId, new Set(missing.map((m) => m.id)))

  const { moves, stillNew } = matchMoves(p.deferred, [...missing, ...elsewhere.candidates])
  const relink = core.sql.q(
    `UPDATE files SET folder_id = ?, name = ?, name_fold = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`
  )
  core.sql.tx(() => {
    for (const { file: f, id } of moves) relink.run(f.folderId, f.name, nameKey(f.name), f.mtimeMs, f.ctimeMs, f.inode, p.scanId, id)
  })
  const relinked = new Set(moves.map((m) => m.id))
  const newIds = await registerNew(stillNew, p.scanId)

  const sweptAt = Date.now()
  let missingCount = 0
  core.sql.tx(() => {
    for (const m of [...missing, ...elsewhere.vanished]) {
      if (relinked.has(m.id)) continue
      markFileMissing(m.id, sweptAt)
      missingCount++
    }
  })
  const otherRoots = new Set<number>()
  for (const c of elsewhere.candidates) if (c.root_id !== p.rootId && (relinked.has(c.id) || c.status === 'present')) otherRoots.add(c.root_id)
  return { visitedIds, newIds, moved: moves.length, missing: missingCount, sweptAt, otherRoots: [...otherRoots] }
}

/**
 * Move sources outside this scan's sweep for the deferred files: same-content primaries that are already missing,
 * or still marked present in an online root but no longer on disk (moved across folders the partial scan did not
 * visit, or across roots). Offline roots are left alone: their files are unknown, not gone.
 */
async function twinsElsewhere(
  deferred: Fingerprinted[],
  scanId: number,
  inSweep: Set<number>
): Promise<{ candidates: (MissingFile & { root_id: number; status: string })[]; vanished: MissingFile[] }> {
  const candidates: (MissingFile & { root_id: number; status: string })[] = []
  const vanished: MissingFile[] = []
  const seen = new Set(inSweep)
  for (const f of deferred) {
    for (const t of contentTwins(f.size, f.quickHash)) {
      if (seen.has(t.id) || t.seen_scan_id === scanId) continue
      seen.add(t.id)
      if (t.status === 'missing') candidates.push(t)
      else if (t.root_status === 'online') {
        // Vanished/unreadable at its catalogued path: a move source (marked missing below unless relinked).
        const there = await stat(join(t.root_path, t.rel_path, t.name)).catch(() => null)
        if (!there) {
          candidates.push(t)
          vanished.push(t)
        }
      }
    }
  }
  return { candidates, vanished }
}
