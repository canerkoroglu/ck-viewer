import { basename } from 'node:path'
import { core } from '../ctx'
import { chunks, qs } from '../util'
import type { ExistingFile, MissingFile } from './plan'

/** Named catalog queries of the scanner (folders / files bookkeeping). */

export interface ScanRootRow {
  id: number
  current_path: string
  status: string
  last_scan_at: number | null
}

export function scanRootRow(rootId: number): ScanRootRow | undefined {
  return core.sql.get<ScanRootRow>('SELECT id, current_path, status, last_scan_at FROM roots WHERE id = ?', rootId)
}

export function setRootStatus(rootId: number, status: 'online' | 'offline'): void {
  core.sql.q('UPDATE roots SET status = ? WHERE id = ?').run(status, rootId)
}

export function knownFolderPaths(rootId: number): Set<string> {
  return new Set(core.sql.col<string>('SELECT rel_path FROM folders WHERE root_id = ?', rootId))
}

export function folderIdAt(rootId: number, relPath: string): number | undefined {
  return core.sql.val('SELECT id FROM folders WHERE root_id = ? AND rel_path = ?', rootId, relPath)
}

/**
 * Ids of the given folders (the folders visited by one scan). One statement per 30 000 paths stays under
 * SQLite's 32 766 bound-variable limit on huge full scans; realistic libraries still run a single query.
 */
export function folderIdsAt(rootId: number, relPaths: string[]): number[] {
  const out: number[] = []
  for (const part of chunks(relPaths, 30_000)) {
    const ids = core.sql.db
      .prepare<unknown[], number>(`SELECT id FROM folders WHERE root_id = ? AND rel_path IN (${qs(part.length)})`)
      .pluck()
      .all(rootId, ...part)
    for (const id of ids) out.push(id)
  }
  return out
}

export function presentFolderIds(rootId: number): number[] {
  return core.sql.col(`SELECT id FROM folders WHERE root_id = ? AND status = 'present'`, rootId)
}

export function upsertFolder(rootId: number, relPath: string, parentId: number | null, mtimeMs: number): number {
  const id = folderIdAt(rootId, relPath)
  if (id !== undefined) {
    // parent_id is repaired too: folders merged in from a nested root start without a parent in this root.
    core.sql.q(`UPDATE folders SET mtime_ms = ?, status = 'present', parent_id = coalesce(?, parent_id) WHERE id = ?`).run(Math.floor(mtimeMs), parentId, id)
    return id
  }
  const name = relPath ? basename(relPath) : ''
  return Number(
    core.sql.q('INSERT INTO folders(root_id, parent_id, rel_path, name, mtime_ms) VALUES (?,?,?,?,?)').run(rootId, parentId, relPath, name, Math.floor(mtimeMs))
      .lastInsertRowid
  )
}

export function markFoldersMissing(ids: number[]): void {
  for (const c of chunks(ids)) core.sql.db.prepare(`UPDATE folders SET status = 'missing' WHERE id IN (${qs(c.length)})`).run(...c)
}

/** Catalogued files of a folder by name. */
export function existingFiles(folderId: number): Map<string, ExistingFile> {
  const rows = core.sql.all<ExistingFile>('SELECT id, name, size, mtime_ms, status, photo_id, role FROM files WHERE folder_id = ?', folderId)
  return new Map(rows.map((r) => [r.name, r]))
}

/** Present primary files in the given folders that this scan did not see. */
export function unseenPrimaries(scanId: number, folderIds: number[]): MissingFile[] {
  const out: MissingFile[] = []
  for (const c of chunks(folderIds)) {
    const rows = core.sql.db
      .prepare<unknown[], MissingFile>(
        `SELECT id, size, quick_hash, photo_id FROM files WHERE role = 'primary' AND status = 'present' AND seen_scan_id < ?
         AND folder_id IN (${qs(c.length)})`
      )
      .all(scanId, ...c)
    for (const r of rows) out.push(r)
  }
  return out
}

/** Present primary files in the given folders (folders that vanished entirely). */
export function presentPrimaries(folderIds: number[]): MissingFile[] {
  const out: MissingFile[] = []
  for (const c of chunks(folderIds)) {
    const rows = core.sql.db
      .prepare<unknown[], MissingFile>(
        `SELECT id, size, quick_hash, photo_id FROM files WHERE role = 'primary' AND status = 'present' AND folder_id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const r of rows) out.push(r)
  }
  return out
}

/** Present Live motion files in the given folders that this scan did not see. */
export function unseenMotionFiles(scanId: number, folderIds: number[]): { id: number; photo_id: number | null }[] {
  const out: { id: number; photo_id: number | null }[] = []
  for (const c of chunks(folderIds)) {
    const rows = core.sql.db
      .prepare<unknown[], { id: number; photo_id: number | null }>(
        `SELECT id, photo_id FROM files WHERE role = 'sidecar_other' AND status = 'present' AND seen_scan_id < ?
         AND folder_id IN (${qs(c.length)})`
      )
      .all(scanId, ...c)
    for (const r of rows) out.push(r)
  }
  return out
}

export function markFileSeen(scanId: number, fileId: number): void {
  core.sql.q(`UPDATE files SET seen_scan_id = ? WHERE id = ?`).run(scanId, fileId)
}

export function markFileMissing(fileId: number, now: number): void {
  core.sql.q(`UPDATE files SET status = 'missing', missing_since = ? WHERE id = ?`).run(now, fileId)
}

/** Catalogued primary file with the same (size, quick_hash) as a newly found one: a possible move source. */
export interface ContentTwin extends MissingFile {
  status: string
  name: string
  seen_scan_id: number
  rel_path: string
  root_id: number
  root_path: string
  root_status: string
}

/** Present or missing primary files of live roots with this fingerprint (any root, any folder). */
export function contentTwins(size: number, quickHash: Buffer): ContentTwin[] {
  return core.sql.all<ContentTwin>(
    `SELECT f.id, f.size, f.quick_hash, f.photo_id, f.status, f.name, f.seen_scan_id, d.rel_path, d.root_id,
       r.current_path AS root_path, r.status AS root_status
     FROM files f JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id
     WHERE f.quick_hash = ? AND f.size = ? AND f.role = 'primary' AND f.status IN ('present', 'missing') AND r.status <> 'removed'`,
    quickHash,
    size
  )
}

/** Whether any catalogued primary file has this fingerprint (cheap indexed probe before deferring a first-scan file). */
export function hasContentTwin(size: number, quickHash: Buffer): boolean {
  return (
    core.sql.val(`SELECT 1 FROM files WHERE quick_hash = ? AND size = ? AND role = 'primary' AND status IN ('present', 'missing') LIMIT 1`, quickHash, size) !==
    undefined
  )
}

export function refreshPhotoCounts(rootId: number): void {
  core.sql
    .q(
      `UPDATE folders SET photo_count = (SELECT count(*) FROM files f WHERE f.folder_id = folders.id AND f.role = 'primary' AND f.status = 'present')
       WHERE root_id = ?`
    )
    .run(rootId)
}
