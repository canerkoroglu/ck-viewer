import type { Database } from 'better-sqlite3'
import { existsSync, renameSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { log } from '../../node/log'
import { nameKey, qs } from '../util'

/**
 * Two-phase, journaled file renames (LIB-08) with crash recovery and undo.
 *
 * Phase 1 moves every source to a hidden temp name in its folder (`.ck-<batch>-<row>.tmp`), phase 2 moves temp
 * names to targets — so chains and swaps (a→b, b→a) are safe. The batch state records the phase:
 * recovery rolls an interrupted phase 1 back and an interrupted phase 2 forward. Undo runs the same two phases
 * from the journal in reverse. Catalog `files` rows are updated in place right after every disk rename (no await
 * in between), so user data attached to photos is untouched.
 */

export interface PlannedOp {
  fileId: number
  photoId: number
  role: 'primary' | 'sidecar_xmp'
  from: string
  to: string
}

interface Row {
  id: number
  file_id: number | null
  photo_id: number | null
  role: string | null
  from_path: string
  to_path: string
  tmp_path: string | null
  status: 'planned' | 'applied' | 'failed' | 'undone'
}

export interface RunOutcome {
  batchId: number
  done: number
  failed: number
  state: string
  photoIds: number[]
  errors: { path: string; error: string }[]
}

const OPEN_STATES = ['planned', 'applying', 'committing', 'undoing', 'undo_committing'] as const

export function createBatch(db: Database, b: { label: string; template: string | null; ops: PlannedOp[] }): number {
  const now = Date.now()
  return db
    .transaction(() => {
      const id = Number(
        db
          .prepare(`INSERT INTO file_ops_batches(op, label, template, item_count, state, created_at) VALUES ('rename', ?, ?, ?, 'planned', ?)`)
          .run(b.label, b.template, b.ops.length, now).lastInsertRowid
      )
      const ins = db.prepare(
        `INSERT INTO file_ops_journal(batch_id, op, file_id, photo_id, role, from_path, to_path, status) VALUES (?, 'rename', ?, ?, ?, ?, ?, 'planned')`
      )
      for (const o of b.ops) ins.run(id, o.fileId, o.photoId, o.role, o.from, o.to)
      return id
    })
    .immediate()
}

/** Catalog side of a disk rename: keeps the `files` row (and everything hanging off its photo). */
class FileRows {
  private folderOf
  private clash
  private setName
  constructor(private db: Database) {
    this.folderOf = db.prepare<unknown[], number>('SELECT folder_id FROM files WHERE id = ?').pluck()
    this.clash = db.prepare('SELECT id FROM files WHERE folder_id = ? AND name = ? AND id <> ? LIMIT 1')
    this.setName = db.prepare(`UPDATE files SET name = ?, name_fold = ?, status = 'present', missing_since = NULL WHERE id = ?`)
  }
  /** Another catalog row already uses this name in the file's folder. */
  conflicts(fileId: number | null, path: string): boolean {
    if (fileId === null) return false
    const folderId = this.folderOf.get(fileId)
    return folderId !== undefined && !!this.clash.get(folderId, basename(path), fileId)
  }
  rename(fileId: number | null, path: string): void {
    if (fileId === null) return
    const name = basename(path)
    this.setName.run(name, nameKey(name), fileId)
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Primaries first, each followed by its sidecars (a failed primary drags its sidecars along). */
function groups(rows: Row[]): Row[][] {
  const by = new Map<string, Row[]>()
  for (const r of rows) {
    const k = r.photo_id === null ? `r${r.id}` : `p${r.photo_id}`
    let g = by.get(k)
    if (!g) by.set(k, (g = []))
    g.push(r)
  }
  for (const g of by.values()) g.sort((a, b) => Number(b.role === 'primary') - Number(a.role === 'primary'))
  return [...by.values()]
}

interface CountsRow {
  n: number
  applied: number | null
  undone: number | null
  failed: number | null
}

function finalState(db: Database, batchId: number): string {
  // Aggregate query: always exactly one row.
  const c = db
    .prepare<unknown[], CountsRow>(
      `SELECT count(*) AS n, sum(status = 'applied') AS applied, sum(status = 'undone') AS undone, sum(status = 'failed') AS failed
       FROM file_ops_journal WHERE batch_id = ? AND op = 'rename'`
    )
    .get(batchId)!
  const applied = c.applied ?? 0
  const undone = c.undone ?? 0
  if (undone > 0 && applied === 0) return 'undone'
  if (applied === c.n) return 'applied'
  if (applied === 0) return 'failed'
  return 'partial'
}

function finish(db: Database, batchId: number, error: string | null, reverse: boolean): string {
  const state = finalState(db, batchId)
  db.prepare(
    `UPDATE file_ops_batches SET state = ?, error = ?, finished_at = coalesce(finished_at, ?), undone_at = CASE WHEN ? THEN ? ELSE undone_at END WHERE id = ?`
  ).run(state, error, Date.now(), reverse && state === 'undone' ? 1 : 0, Date.now(), batchId)
  return state
}

/**
 * Executes a batch: `forward` applies planned rows, `reverse` undoes applied rows. Synchronous disk renames so no
 * other Core task interleaves between a rename and its catalog update.
 */
export function runBatch(db: Database, batchId: number, direction: 'forward' | 'reverse'): RunOutcome {
  const reverse = direction === 'reverse'
  const rows = db
    .prepare<unknown[], Row>(`SELECT * FROM file_ops_journal WHERE batch_id = ? AND op = 'rename' AND status = ? ORDER BY id`)
    .all(batchId, reverse ? 'applied' : 'planned')
  const files = new FileRows(db)
  const src = (r: Row) => (reverse ? r.to_path : r.from_path)
  const dst = (r: Row) => (reverse ? r.from_path : r.to_path)
  const okStatus = reverse ? 'undone' : 'applied'
  const setTmp = db.prepare('UPDATE file_ops_journal SET tmp_path = ?, error = NULL WHERE id = ?')
  const setState = db.prepare('UPDATE file_ops_batches SET state = ? WHERE id = ?')
  const done = db.prepare('UPDATE file_ops_journal SET status = ?, error = NULL, applied_at = ? WHERE id = ?')
  const fail = db.prepare(`UPDATE file_ops_journal SET status = CASE WHEN status = 'planned' THEN 'failed' ELSE status END, error = ? WHERE id = ?`)
  const out: RunOutcome = { batchId, done: 0, failed: 0, state: '', photoIds: [], errors: [] }
  const photoIds = new Set<number>()
  const failRow = (r: Row, error: string) => {
    fail.run(error, r.id)
    out.failed++
    out.errors.push({ path: src(r), error })
  }

  db.transaction(() => {
    for (const r of rows) {
      r.tmp_path = join(dirname(src(r)), `.ck-${batchId}-${r.id}.tmp`)
      setTmp.run(r.tmp_path, r.id)
    }
    setState.run(reverse ? 'undoing' : 'applying', batchId)
  }).immediate()

  /** Moves a file from `at` back to its source name; when that name is taken it stays where it is. */
  const putBack = (r: Row, at: string, error: string) => {
    let back = false
    try {
      back = tryRename(at, src(r))
    } catch {
      // Source name unreachable: the file stays at `at`, which failRow reports.
      back = false
    }
    files.rename(r.file_id, back ? src(r) : at)
    failRow(r, back ? error : `${error}; file left at ${at}`)
  }

  // Phase 1: sources → temp names. Primaries come first in each group, so a failed primary leaves nothing moved.
  const staged: Row[][] = []
  for (const g of groups(rows)) {
    const moved: Row[] = []
    let primaryFailed = false
    for (const r of g) {
      if (primaryFailed) {
        failRow(r, 'Primary file could not be renamed')
        continue
      }
      try {
        if (!existsSync(src(r))) throw new Error('File not found')
        renameSync(src(r), r.tmp_path!)
        files.rename(r.file_id, r.tmp_path!)
        moved.push(r)
      } catch (e) {
        // Per-file failure: recorded on the journal row and returned in the outcome.
        if (r.role === 'primary') primaryFailed = true
        failRow(r, errText(e))
      }
    }
    if (moved.length) staged.push(moved)
  }

  setState.run(reverse ? 'undo_committing' : 'committing', batchId)

  // Phase 2: temp names → targets.
  const now = Date.now()
  for (const g of staged) {
    for (let i = 0; i < g.length; i++) {
      const r = g[i]
      let at = r.tmp_path!
      try {
        if (existsSync(dst(r)) || files.conflicts(r.file_id, dst(r))) throw new Error(`${basename(dst(r))} already exists`)
        renameSync(r.tmp_path!, dst(r))
        at = dst(r)
        db.transaction(() => {
          files.rename(r.file_id, dst(r))
          done.run(okStatus, now, r.id)
        })()
        out.done++
        if (r.photo_id !== null) photoIds.add(r.photo_id)
      } catch (e) {
        // Per-file failure: moved back (or left at the temp name) and reported via failRow.
        putBack(r, at, errText(e))
        if (r.role === 'primary') {
          // Keep sidecars next to their primary's name.
          for (const s of g.slice(i + 1)) putBack(s, s.tmp_path!, 'Primary file could not be renamed')
          break
        }
      }
    }
  }
  out.state = finish(db, batchId, out.errors.length ? `${out.errors.length} file(s) failed` : null, reverse)
  out.photoIds = [...photoIds]
  return out
}

function tryRename(a: string, b: string): boolean {
  if (!existsSync(a) || existsSync(b)) return false
  renameSync(a, b)
  return true
}

/**
 * Startup crash recovery: reconciles every batch left in an open state with what is on disk.
 * Returns the recovered batch ids and touched photos.
 */
export function recoverBatches(db: Database): { batches: number[]; photoIds: number[] } {
  const open = db
    .prepare<unknown[], { id: number; state: (typeof OPEN_STATES)[number] }>(
      `SELECT id, state FROM file_ops_batches WHERE state IN (${qs(OPEN_STATES.length)})`
    )
    .all(...OPEN_STATES)
  const files = new FileRows(db)
  const photoIds = new Set<number>()
  const mark = db.prepare('UPDATE file_ops_journal SET status = ?, error = ?, applied_at = coalesce(applied_at, ?) WHERE id = ?')
  for (const b of open) {
    const rows = db.prepare<unknown[], Row>(`SELECT * FROM file_ops_journal WHERE batch_id = ? AND op = 'rename' ORDER BY id`).all(b.id)
    const now = Date.now()
    const atTmp = (r: Row) => !!r.tmp_path && existsSync(r.tmp_path)
    for (const r of rows) {
      if (r.photo_id !== null) photoIds.add(r.photo_id)
      try {
        switch (b.state) {
          case 'planned':
            if (r.status === 'planned') mark.run('failed', 'Interrupted before start', null, r.id)
            break
          case 'applying': // roll back
            if (r.status !== 'planned') break
            if (atTmp(r)) tryRename(r.tmp_path!, r.from_path)
            files.rename(r.file_id, existsSync(r.from_path) ? r.from_path : r.tmp_path!)
            mark.run('failed', 'Interrupted; original name kept', null, r.id)
            break
          case 'committing': // roll forward
            if (r.status !== 'planned') break
            if (atTmp(r)) {
              if (!files.conflicts(r.file_id, r.to_path) && tryRename(r.tmp_path!, r.to_path)) {
                files.rename(r.file_id, r.to_path)
                mark.run('applied', null, now, r.id)
              } else {
                const back = tryRename(r.tmp_path!, r.from_path)
                files.rename(r.file_id, back ? r.from_path : r.tmp_path!)
                mark.run('failed', back ? 'Interrupted; original name kept' : `Interrupted; file left at ${r.tmp_path}`, null, r.id)
              }
            } else if (existsSync(r.to_path) && !existsSync(r.from_path)) {
              files.rename(r.file_id, r.to_path)
              mark.run('applied', null, now, r.id)
            } else {
              files.rename(r.file_id, r.from_path)
              mark.run('failed', 'Interrupted; original name kept', null, r.id)
            }
            break
          case 'undoing': // roll back the undo: files return to their renamed names
            if (r.status !== 'applied') break
            if (atTmp(r)) tryRename(r.tmp_path!, r.to_path)
            files.rename(r.file_id, existsSync(r.to_path) ? r.to_path : r.tmp_path!)
            break
          case 'undo_committing': // finish the undo
            if (r.status !== 'applied') break
            if (atTmp(r)) {
              if (!files.conflicts(r.file_id, r.from_path) && tryRename(r.tmp_path!, r.from_path)) {
                files.rename(r.file_id, r.from_path)
                mark.run('undone', null, now, r.id)
              } else {
                tryRename(r.tmp_path!, r.to_path)
                files.rename(r.file_id, existsSync(r.to_path) ? r.to_path : r.tmp_path!)
              }
            } else if (existsSync(r.from_path) && !existsSync(r.to_path)) {
              files.rename(r.file_id, r.from_path)
              mark.run('undone', null, now, r.id)
            }
            break
        }
      } catch (e) {
        log.warn('rename recovery step failed', { batch: b.id, row: r.id, err: errText(e) })
        db.prepare('UPDATE file_ops_journal SET error = ? WHERE id = ?').run(`Recovery failed: ${errText(e)}`, r.id)
      }
    }
    finish(db, b.id, 'Recovered after an interruption', b.state === 'undoing' || b.state === 'undo_committing')
  }
  return { batches: open.map((b) => b.id), photoIds: [...photoIds] }
}
