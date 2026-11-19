import type { Database } from 'better-sqlite3'
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { t } from '@shared/i18n'
import { log } from '../../node/log'
import { nameKey, qs } from '../util'

/**
 * Two-phase, journaled file renames (LIB-08) and moves (LIB-09) with crash recovery and undo.
 *
 * Phase 1 moves every source to a hidden temp name in its *target* folder (`.ck-<batch>-<row>.tmp`), phase 2 moves
 * temp names to targets — so chains and swaps (a→b, b→a) are safe, and a move across volumes (copy + delete) only
 * ever happens in phase 1. The batch state records the phase: recovery rolls an interrupted phase 1 back and an
 * interrupted phase 2 forward. Undo runs the same two phases from the journal in reverse. Catalog `files` rows are
 * updated in place (name and folder) right after every disk operation (no await in between), so photo ids and all
 * user data attached to them are untouched.
 *
 * `runBatch` runs a whole batch synchronously (renames: swaps need one phase over every row). `runBatchInChunks`
 * runs both phases per chunk of photos with a checkpoint in between (moves: progress, pause and cancel); a move
 * plan never targets a name another row vacates, so chunks are independent.
 */

export type FileRole = 'primary' | 'sidecar_xmp' | 'sidecar_other'
export type BatchOp = 'rename' | 'move'

export interface PlannedOp {
  fileId: number
  photoId: number
  role: FileRole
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
  /** Folders created on disk for the targets of this run. */
  createdDirs: string[]
  /** Folders a file left (source folders of the run). */
  leftDirs: string[]
  cancelled: boolean
}

const OPEN_STATES = ['planned', 'applying', 'committing', 'undoing', 'undo_committing'] as const

export function createBatch(db: Database, b: { op?: BatchOp; label: string; template: string | null; ops: PlannedOp[]; options?: object | null }): number {
  const now = Date.now()
  const op = b.op ?? 'rename'
  return db
    .transaction(() => {
      const id = Number(
        db
          .prepare(`INSERT INTO file_ops_batches(op, label, template, item_count, state, created_at, options) VALUES (?, ?, ?, ?, 'planned', ?, ?)`)
          .run(op, b.label, b.template, b.ops.length, now, b.options ? JSON.stringify(b.options) : null).lastInsertRowid
      )
      const ins = db.prepare(
        `INSERT INTO file_ops_journal(batch_id, op, file_id, photo_id, role, from_path, to_path, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned')`
      )
      for (const o of b.ops) ins.run(id, op, o.fileId, o.photoId, o.role, o.from, o.to)
      return id
    })
    .immediate()
}

const isWithin = (dir: string, root: string) => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * Catalog side of a disk rename/move: keeps the `files` row (and everything hanging off its photo) and points it at
 * the new name and folder. Target folders get catalog rows (and their parents) as soon as a file lands in them.
 */
class FileRows {
  private folderOf
  private folderPathOf
  private clash
  private setName
  private setPlace
  private folderRow
  private insFolder
  private presentFolder
  private roots: { id: number; path: string }[]
  private byDir = new Map<string, number>()
  /** Folders whose photo counts changed. */
  readonly touched = new Set<number>()
  constructor(private db: Database) {
    this.folderOf = db.prepare<unknown[], number>('SELECT folder_id FROM files WHERE id = ?').pluck()
    this.folderPathOf = db.prepare<unknown[], { root: string; rel: string }>(
      'SELECT r.current_path AS root, d.rel_path AS rel FROM folders d JOIN roots r ON r.id = d.root_id WHERE d.id = ?'
    )
    this.clash = db.prepare('SELECT id FROM files WHERE folder_id = ? AND name = ? AND id <> ? LIMIT 1')
    this.setName = db.prepare(`UPDATE files SET name = ?, name_fold = ?, status = 'present', missing_since = NULL WHERE id = ?`)
    this.setPlace = db.prepare(`UPDATE files SET folder_id = ?, name = ?, name_fold = ?, status = 'present', missing_since = NULL WHERE id = ?`)
    this.folderRow = db.prepare<unknown[], { id: number; status: string }>('SELECT id, status FROM folders WHERE root_id = ? AND rel_path = ?')
    this.insFolder = db.prepare('INSERT INTO folders(root_id, parent_id, rel_path, name) VALUES (?, ?, ?, ?)')
    this.presentFolder = db.prepare(`UPDATE folders SET status = 'present' WHERE id = ?`)
    this.roots = db
      .prepare<unknown[], { id: number; path: string }>(`SELECT id, current_path AS path FROM roots WHERE status <> 'removed'`)
      .all()
      .sort((a, b) => b.path.length - a.path.length)
  }

  private folderPath(folderId: number): string | undefined {
    const r = this.folderPathOf.get(folderId)
    return r && (r.rel ? join(r.root, r.rel) : r.root)
  }

  /** Catalog folder of an absolute directory (created with its parents when `create`); undefined outside the library. */
  folderAt(dir: string, create: boolean): number | undefined {
    const cached = this.byDir.get(dir)
    if (cached !== undefined) return cached
    const root = this.roots.find((r) => isWithin(dir, r.path))
    if (!root) return undefined
    const rel = relative(root.path, dir).split(sep).join('/')
    const row = this.folderRow.get(root.id, rel)
    let id: number | undefined
    if (row) {
      if (create && row.status !== 'present') this.presentFolder.run(row.id)
      id = row.id
    } else if (create) {
      const parent = rel ? this.folderAt(dirname(dir), true) : null
      id = Number(this.insFolder.run(root.id, parent ?? null, rel, rel ? basename(dir) : '').lastInsertRowid)
    }
    if (id !== undefined) this.byDir.set(dir, id)
    return id
  }

  /** Another catalog row already uses this name in the target folder. */
  conflicts(fileId: number | null, path: string): boolean {
    if (fileId === null) return false
    const folderId = this.folderAt(dirname(path), false)
    return folderId !== undefined && !!this.clash.get(folderId, basename(path), fileId)
  }

  /** Points the row at `path`: same folder → new name; another folder → new folder (catalogued on demand) and name. */
  place(fileId: number | null, path: string): void {
    if (fileId === null) return
    const name = basename(path)
    const current = this.folderOf.get(fileId)
    if (current === undefined) return
    const dir = dirname(path)
    if (this.folderPath(current) === dir) {
      this.setName.run(name, nameKey(name), fileId)
      return
    }
    const folderId = this.folderAt(dir, true)
    // Outside every library folder (a root was removed meanwhile): the row keeps its folder, only the name follows.
    if (folderId === undefined) {
      this.setName.run(name, nameKey(name), fileId)
      return
    }
    this.setPlace.run(folderId, name, nameKey(name), fileId)
    this.touched.add(current)
    this.touched.add(folderId)
  }

  refreshCounts(): void {
    const q = this.db.prepare(
      `UPDATE folders SET photo_count = (SELECT count(*) FROM files f WHERE f.folder_id = folders.id AND f.role = 'primary' AND f.status = 'present') WHERE id = ?`
    )
    for (const id of this.touched) q.run(id)
    this.touched.clear()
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
}

function finalState(db: Database, batchId: number, op: BatchOp): string {
  // Aggregate query: always exactly one row.
  const c = db
    .prepare<unknown[], CountsRow>(
      `SELECT count(*) AS n, sum(status = 'applied') AS applied, sum(status = 'undone') AS undone FROM file_ops_journal WHERE batch_id = ? AND op = ?`
    )
    .get(batchId, op)!
  const applied = c.applied ?? 0
  const undone = c.undone ?? 0
  if (undone > 0 && applied === 0) return 'undone'
  if (applied === c.n) return 'applied'
  if (applied === 0) return 'failed'
  return 'partial'
}

function finish(db: Database, batchId: number, op: BatchOp, error: string | null, reverse: boolean): string {
  const state = finalState(db, batchId, op)
  db.prepare(
    `UPDATE file_ops_batches SET state = ?, error = ?, finished_at = coalesce(finished_at, ?), undone_at = CASE WHEN ? THEN ? ELSE undone_at END WHERE id = ?`
  ).run(state, error, Date.now(), reverse && state === 'undone' ? 1 : 0, Date.now(), batchId)
  return state
}

/** Same-volume rename, or copy (mtime kept) + delete across volumes. A partial copy is removed before rethrowing. */
function moveFile(a: string, b: string): void {
  try {
    renameSync(a, b)
    return
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
  }
  try {
    copyFileSync(a, b, constants.COPYFILE_EXCL)
    const st = statSync(a)
    utimesSync(b, st.atime, st.mtime)
  } catch (e) {
    rmSync(b, { force: true })
    throw e
  }
  unlinkSync(a)
}

function tryRename(a: string, b: string): boolean {
  if (!existsSync(a) || existsSync(b)) return false
  moveFile(a, b)
  return true
}

/**
 * A temp file next to a source that still exists is an unfinished cross-volume copy (a same-volume rename is atomic,
 * so there the temp file *is* the original and is kept).
 */
function partialCopy(tmp: string, src: string): boolean {
  try {
    return existsSync(src) && statSync(tmp).dev !== statSync(dirname(src)).dev
  } catch {
    // Unreadable: not provably a copy, keep it.
    return false
  }
}

/** Creates `dir` and its missing parents; returns the folders that were created (outermost first). */
function ensureDir(dir: string): string[] {
  const missing: string[] = []
  for (let d = dir; !existsSync(d); d = dirname(d)) {
    missing.unshift(d)
    if (dirname(d) === d) break
  }
  if (missing.length) mkdirSync(dir, { recursive: true })
  return missing
}

interface Run {
  db: Database
  batchId: number
  op: BatchOp
  reverse: boolean
  files: FileRows
  out: RunOutcome
  photoIds: Set<number>
  createdDirs: Set<string>
  leftDirs: Set<string>
  src: (r: Row) => string
  dst: (r: Row) => string
  setTmp: (tmp: string, id: number) => void
  setState: (state: string) => void
  done: (id: number) => void
  failRow: (r: Row, error: string) => void
}

function begin(db: Database, batchId: number, direction: 'forward' | 'reverse'): { run: Run; rows: Row[] } {
  const reverse = direction === 'reverse'
  const op = db.prepare<unknown[], BatchOp>('SELECT op FROM file_ops_batches WHERE id = ?').pluck().get(batchId) ?? 'rename'
  const rows = db
    .prepare<unknown[], Row>(`SELECT * FROM file_ops_journal WHERE batch_id = ? AND op = ? AND status = ? ORDER BY id`)
    .all(batchId, op, reverse ? 'applied' : 'planned')
  const setTmp = db.prepare('UPDATE file_ops_journal SET tmp_path = ?, error = NULL WHERE id = ?')
  const setState = db.prepare('UPDATE file_ops_batches SET state = ? WHERE id = ?')
  const done = db.prepare('UPDATE file_ops_journal SET status = ?, error = NULL, applied_at = ? WHERE id = ?')
  const fail = db.prepare(`UPDATE file_ops_journal SET status = CASE WHEN status = 'planned' THEN 'failed' ELSE status END, error = ? WHERE id = ?`)
  const okStatus = reverse ? 'undone' : 'applied'
  const out: RunOutcome = { batchId, done: 0, failed: 0, state: '', photoIds: [], errors: [], createdDirs: [], leftDirs: [], cancelled: false }
  const src = (r: Row) => (reverse ? r.to_path : r.from_path)
  const run: Run = {
    db,
    batchId,
    op,
    reverse,
    files: new FileRows(db),
    out,
    photoIds: new Set(),
    createdDirs: new Set(),
    leftDirs: new Set(),
    src,
    dst: (r) => (reverse ? r.from_path : r.to_path),
    setTmp: (tmp, id) => setTmp.run(tmp, id),
    setState: (state) => setState.run(state, batchId),
    done: (id) => done.run(okStatus, Date.now(), id),
    failRow: (r, error) => {
      fail.run(error, r.id)
      out.failed++
      out.errors.push({ path: src(r), error })
    }
  }
  return { run, rows }
}

/** Both phases over `gs` (complete photo groups). Synchronous: no other Core task interleaves with disk + catalog. */
function runGroups(c: Run, gs: Row[][]): void {
  const { db, files, src, dst, failRow } = c
  db.transaction(() => {
    for (const g of gs)
      for (const r of g) {
        r.tmp_path = join(dirname(dst(r)), `.ck-${c.batchId}-${r.id}.tmp`)
        c.setTmp(r.tmp_path, r.id)
      }
    c.setState(c.reverse ? 'undoing' : 'applying')
  }).immediate()

  /** Moves a file from `at` back to its source; when that name is taken it stays where it is. */
  const putBack = (r: Row, at: string, error: string) => {
    let back = false
    try {
      back = tryRename(at, src(r))
    } catch {
      // Source unreachable: the file stays at `at`, which failRow reports.
      back = false
    }
    files.place(r.file_id, back ? src(r) : at)
    failRow(r, back ? error : t('core.fileops.fileLeftAt', { error, path: at }))
  }

  // Phase 1: sources → temp names in the target folders. Primaries come first in each group, so a failed primary
  // leaves nothing moved.
  const staged: Row[][] = []
  for (const g of gs) {
    const moved: Row[] = []
    let primaryFailed = false
    for (const r of g) {
      if (primaryFailed) {
        failRow(r, t('core.fileops.primaryFailed'))
        continue
      }
      try {
        if (!existsSync(src(r))) throw new Error(t('core.fileops.fileNotFound'))
        const dir = dirname(r.tmp_path!)
        if (dir !== dirname(src(r))) {
          if (files.folderAt(dir, true) === undefined) throw new Error(t('core.fileops.outsideLibrary'))
          for (const d of ensureDir(dir)) c.createdDirs.add(d)
        }
        moveFile(src(r), r.tmp_path!)
        files.place(r.file_id, r.tmp_path!)
        moved.push(r)
      } catch (e) {
        // Per-file failure: recorded on the journal row and returned in the outcome.
        if (r.role === 'primary') primaryFailed = true
        failRow(r, errText(e))
      }
    }
    if (moved.length) staged.push(moved)
  }

  c.setState(c.reverse ? 'undo_committing' : 'committing')

  // Phase 2: temp names → targets (same folder).
  for (const g of staged) {
    for (let i = 0; i < g.length; i++) {
      const r = g[i]
      let at = r.tmp_path!
      try {
        if (existsSync(dst(r)) || files.conflicts(r.file_id, dst(r))) throw new Error(t('core.fileops.alreadyExists', { name: basename(dst(r)) }))
        renameSync(r.tmp_path!, dst(r))
        at = dst(r)
        db.transaction(() => {
          files.place(r.file_id, dst(r))
          c.done(r.id)
        })()
        c.out.done++
        if (dirname(src(r)) !== dirname(dst(r))) c.leftDirs.add(dirname(src(r)))
        if (r.photo_id !== null) c.photoIds.add(r.photo_id)
      } catch (e) {
        // Per-file failure: moved back (or left at the temp name) and reported via putBack.
        putBack(r, at, errText(e))
        if (r.role === 'primary') {
          // Keep sidecars next to their primary.
          for (const s of g.slice(i + 1)) putBack(s, s.tmp_path!, t('core.fileops.primaryFailed'))
          break
        }
      }
    }
  }
  files.refreshCounts()
}

function end(c: Run): RunOutcome {
  const { out } = c
  out.state = finish(c.db, c.batchId, c.op, out.errors.length ? t('core.fileops.filesFailed', { count: out.errors.length }) : null, c.reverse)
  out.photoIds = [...c.photoIds]
  out.createdDirs = [...c.createdDirs]
  out.leftDirs = [...c.leftDirs]
  return out
}

/** Executes a batch in one go: `forward` applies planned rows, `reverse` undoes applied rows. */
export function runBatch(db: Database, batchId: number, direction: 'forward' | 'reverse'): RunOutcome {
  const { run, rows } = begin(db, batchId, direction)
  runGroups(run, groups(rows))
  return end(run)
}

export interface ChunkHooks {
  /** Photos per chunk. */
  size?: number
  /** Awaited between chunks (pause); throwing stops the run (cancel). */
  checkpoint(): Promise<void>
  progress?(done: number, total: number): void
}

/**
 * Executes a batch chunk by chunk with `checkpoint()` in between. A cancelled forward run fails its remaining rows
 * (nothing moved); a cancelled undo leaves them applied (the batch stays undoable).
 */
export async function runBatchInChunks(db: Database, batchId: number, direction: 'forward' | 'reverse', hooks: ChunkHooks): Promise<RunOutcome> {
  const { run, rows } = begin(db, batchId, direction)
  const gs = groups(rows)
  const size = hooks.size ?? 50
  let i = 0
  hooks.progress?.(0, rows.length)
  try {
    for (; i < gs.length; i += size) {
      if (i) await hooks.checkpoint()
      runGroups(run, gs.slice(i, i + size))
      hooks.progress?.(run.out.done + run.out.failed, rows.length)
    }
  } catch (e) {
    run.out.cancelled = true
    log.info('file operation stopped', { batchId, reason: errText(e) })
    if (!run.reverse) {
      const fail = db.prepare(`UPDATE file_ops_journal SET status = 'failed', error = ? WHERE id = ? AND status = 'planned'`)
      db.transaction(() => {
        for (const g of gs.slice(i)) for (const r of g) fail.run(t('core.fileops.cancelled'), r.id)
      })()
    }
  }
  return end(run)
}

/**
 * Removes now-empty folders (on disk and in the catalog), walking up to — never including — the library folder, or
 * only through `only` when given. A folder stays when it holds anything but `.DS_Store`, or when catalog rows (files
 * in any state, sub-folders) still point at it. Returns the removed folders.
 */
export function pruneEmptyFolders(db: Database, dirs: string[], only?: Set<string>): string[] {
  const roots = db.prepare<unknown[], string>(`SELECT current_path FROM roots WHERE status <> 'removed'`).pluck().all()
  const files = new FileRows(db)
  const used = db.prepare('SELECT 1 FROM files WHERE folder_id = ? UNION ALL SELECT 1 FROM folders WHERE parent_id = ? LIMIT 1')
  const del = db.prepare('DELETE FROM folders WHERE id = ?')
  const removed: string[] = []
  const tryRemove = (dir: string): boolean => {
    if ((only && !only.has(dir)) || !roots.some((r) => isWithin(dir, r) && dir !== r)) return false
    const folderId = files.folderAt(dir, false)
    if (folderId !== undefined && used.get(folderId, folderId)) return false
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      // Already gone or unreadable: nothing to remove.
      return false
    }
    if (entries.some((n) => n !== '.DS_Store')) return false
    try {
      if (entries.length) rmSync(join(dir, '.DS_Store'), { force: true })
      rmdirSync(dir)
    } catch (e) {
      log.warn('could not remove empty folder', { dir, err: errText(e) })
      return false
    }
    if (folderId !== undefined) del.run(folderId)
    removed.push(dir)
    return true
  }
  // Deepest first, so a parent is only checked after its emptied children.
  for (const d of [...new Set(dirs)].sort((a, b) => b.length - a.length)) {
    for (let dir = d; tryRemove(dir); dir = dirname(dir));
  }
  return removed
}

/**
 * Startup crash recovery: reconciles every batch left in an open state with what is on disk.
 * Returns the recovered batch ids and touched photos.
 */
export function recoverBatches(db: Database): { batches: number[]; photoIds: number[] } {
  const open = db
    .prepare<unknown[], { id: number; op: BatchOp; state: (typeof OPEN_STATES)[number] }>(
      `SELECT id, op, state FROM file_ops_batches WHERE state IN (${qs(OPEN_STATES.length)})`
    )
    .all(...OPEN_STATES)
  const files = new FileRows(db)
  const photoIds = new Set<number>()
  const mark = db.prepare('UPDATE file_ops_journal SET status = ?, error = ?, applied_at = coalesce(applied_at, ?) WHERE id = ?')
  for (const b of open) {
    const rows = db.prepare<unknown[], Row>(`SELECT * FROM file_ops_journal WHERE batch_id = ? AND op = ? ORDER BY id`).all(b.id, b.op)
    const now = Date.now()
    const atTmp = (r: Row) => !!r.tmp_path && existsSync(r.tmp_path)
    /** Temp file back to `to`; an unfinished cross-volume copy (its source still there) is dropped instead. */
    const unstage = (r: Row, to: string) => {
      if (!atTmp(r)) return
      if (partialCopy(r.tmp_path!, to)) rmSync(r.tmp_path!, { force: true })
      else tryRename(r.tmp_path!, to)
    }
    for (const r of rows) {
      if (r.photo_id !== null) photoIds.add(r.photo_id)
      try {
        switch (b.state) {
          case 'planned':
            if (r.status === 'planned') mark.run('failed', t('core.fileops.interruptedBeforeStart'), null, r.id)
            break
          case 'applying': // roll back
            if (r.status !== 'planned') break
            unstage(r, r.from_path)
            files.place(r.file_id, existsSync(r.from_path) || !r.tmp_path ? r.from_path : r.tmp_path)
            mark.run('failed', t('core.fileops.interruptedKept'), null, r.id)
            break
          case 'committing': // roll forward
            if (r.status !== 'planned') break
            if (atTmp(r)) {
              if (!files.conflicts(r.file_id, r.to_path) && tryRename(r.tmp_path!, r.to_path)) {
                files.place(r.file_id, r.to_path)
                mark.run('applied', null, now, r.id)
              } else {
                const back = tryRename(r.tmp_path!, r.from_path)
                files.place(r.file_id, back ? r.from_path : r.tmp_path!)
                mark.run('failed', back ? t('core.fileops.interruptedKept') : t('core.fileops.interruptedLeftAt', { path: r.tmp_path! }), null, r.id)
              }
            } else if (existsSync(r.to_path) && !existsSync(r.from_path)) {
              files.place(r.file_id, r.to_path)
              mark.run('applied', null, now, r.id)
            } else {
              files.place(r.file_id, r.from_path)
              mark.run('failed', t('core.fileops.interruptedKept'), null, r.id)
            }
            break
          case 'undoing': // roll back the undo: files return to their targets
            if (r.status !== 'applied') break
            unstage(r, r.to_path)
            files.place(r.file_id, existsSync(r.to_path) || !r.tmp_path ? r.to_path : r.tmp_path)
            break
          case 'undo_committing': // finish the undo
            if (r.status !== 'applied') break
            if (atTmp(r)) {
              if (!files.conflicts(r.file_id, r.from_path) && tryRename(r.tmp_path!, r.from_path)) {
                files.place(r.file_id, r.from_path)
                mark.run('undone', null, now, r.id)
              } else {
                tryRename(r.tmp_path!, r.to_path)
                files.place(r.file_id, existsSync(r.to_path) ? r.to_path : r.tmp_path!)
              }
            } else if (existsSync(r.from_path) && !existsSync(r.to_path)) {
              files.place(r.file_id, r.from_path)
              mark.run('undone', null, now, r.id)
            }
            break
        }
      } catch (e) {
        log.warn('file operation recovery step failed', { batch: b.id, row: r.id, err: errText(e) })
        db.prepare('UPDATE file_ops_journal SET error = ? WHERE id = ?').run(t('core.fileops.recoveryFailed', { error: errText(e) }), r.id)
      }
    }
    files.refreshCounts()
    finish(db, b.id, b.op, t('core.fileops.recovered'), b.state === 'undoing' || b.state === 'undo_committing')
  }
  return { batches: open.map((b) => b.id), photoIds: [...photoIds] }
}
