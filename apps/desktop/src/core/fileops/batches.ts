import { z } from 'zod'
import { setTimeout as sleep } from 'node:timers/promises'
import { relative, sep } from 'node:path'
import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { FileOpResultDTO, FileOpsBatchDTO } from '@shared/contract/fileops'
import { core } from '../ctx'
import { holdScans, isScanning } from '../scanner'
import { startJob } from '../scheduler'
import { notifyChanged } from '../tasks/media-tasks'
import { pushUndo } from '../undo'
import { createBatch, pruneEmptyFolders, runBatch, runBatchInChunks, type BatchOp, type FileRole, type PlannedOp, type RunOutcome } from './journal'

/**
 * Journaled file batches (renames LIB-08, moves LIB-09): one file operation at a time, execution with job-center
 * progress for moves, undo/redo (Edit › Undo and Settings › Backups & File Operations), history.
 */

/** Options stored with a move batch (file_ops_batches.options). */
export interface MoveBatchOptions {
  /** Remove source folders the move leaves empty. */
  removeEmpty: boolean
  /** Folders created on disk for the targets; undo removes them again once empty. */
  createdDirs: string[]
}

/** Job-center kind of moves (the sheet's Stop button cancels it via `jobs.cancel`). */
const ORGANIZE_JOB = 'organize'

let busy = false

/**
 * Runs `fn` as the only file operation. Running scans settle first (bounded wait); moves additionally hold new scans
 * for their whole run (see `holdScans`) and refuse to start while a scan is still busy.
 */
export async function exclusive<T>(fn: () => T | Promise<T>, opts: { moves?: boolean } = {}): Promise<T> {
  if (busy) throw new RpcError('CONFLICT', t('core.fileops.busy'))
  busy = true
  let release: (() => void) | undefined
  try {
    for (let i = 0; i < 150 && isScanning(); i++) await sleep(200)
    if (opts.moves) {
      if (isScanning()) throw new RpcError('CONFLICT', t('core.fileops.scanRunning'))
      release = holdScans()
    }
    return await fn()
  } finally {
    release?.()
    busy = false
  }
}

export function afterRun(o: RunOutcome, op: 'rename' | 'organize' | 'undo', moved = false): void {
  if (o.photoIds.length) {
    const ins = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
    core.sql.tx(() => {
      for (const id of o.photoIds) ins.run(id)
    })
    notifyChanged(o.photoIds)
    core.emit('query.invalidated', { reason: moved ? 'organize' : 'rename' })
  }
  // Folders appeared or disappeared: the folder tree and counts refresh.
  if (moved) core.emit('library.changed', {})
  core.emit('fileops.progress', { op, done: o.done, total: o.done + o.failed, message: o.state })
  core.emit('fileops.changed', {})
}

export function result(o: RunOutcome, skipped: number, label: string): FileOpResultDTO {
  return { batchId: o.batchId, done: o.done, failed: o.failed, skipped, state: o.state, errors: o.errors.slice(0, 50), label, cancelled: o.cancelled }
}

export function registerUndo(batchId: number, label: string): void {
  let current = batchId
  pushUndo({
    label,
    undo: async () => {
      await undoBatch(current)
    },
    redo: async () => {
      current = (await redoBatch(current)).batchId ?? current
    }
  })
}

const MoveOptionsSchema = z.object({ removeEmpty: z.boolean().default(false), createdDirs: z.array(z.string()).default([]) })

function moveOptions(batchId: number): MoveBatchOptions {
  const raw = core.sql.val<string | null>('SELECT options FROM file_ops_batches WHERE id = ?', batchId)
  const parsed = MoveOptionsSchema.safeParse(raw ? JSON.parse(raw) : {})
  return parsed.success ? parsed.data : { removeEmpty: false, createdDirs: [] }
}

const inside = (dir: string, of: string) => dir === of || dir.startsWith(of + sep)

/**
 * Runs a move batch (either direction) as a cancellable job-center job, chunk by chunk. Forward: records the created
 * folders and removes emptied source folders when asked. Reverse: removes the folders the move created once empty.
 * Callers hold `exclusive(…, { moves: true })`.
 */
export async function executeMove(batchId: number, direction: 'forward' | 'reverse', label: string): Promise<RunOutcome> {
  const job = startJob(ORGANIZE_JOB, { label })
  const started = Date.now()
  try {
    const o = await runBatchInChunks(core.sql.db, batchId, direction, {
      checkpoint: () => job.checkpoint(),
      progress: (done, total) => {
        const rate = done / Math.max(1, (Date.now() - started) / 1000)
        job.update({ label, done, total, rate, etaSec: rate > 0 ? Math.round((total - done) / rate) : null })
        core.emit('fileops.progress', { op: 'organize', done, total, message: label })
      }
    })
    const opts = moveOptions(batchId)
    if (direction === 'forward') {
      const createdDirs = [...new Set([...opts.createdDirs, ...o.createdDirs])]
      core.sql.q('UPDATE file_ops_batches SET options = ? WHERE id = ?').run(JSON.stringify({ ...opts, createdDirs }), batchId)
      if (opts.removeEmpty) pruneEmptyFolders(core.sql.db, o.leftDirs)
    } else {
      pruneEmptyFolders(
        core.sql.db,
        o.leftDirs.filter((d) => opts.createdDirs.some((c) => inside(d, c))),
        new Set(opts.createdDirs)
      )
    }
    return o
  } finally {
    job.end()
  }
}

export async function undoBatch(batchId: number): Promise<FileOpResultDTO> {
  const b = core.sql.get<{ label: string; state: string; op: BatchOp }>(`SELECT label, state, op FROM file_ops_batches WHERE id = ?`, batchId)
  if (!b) throw new RpcError('NOT_FOUND', t('core.fileops.batchNotFound'))
  const moves = b.op === 'move'
  return exclusive(
    async () => {
      const state = core.sql.val<string>('SELECT state FROM file_ops_batches WHERE id = ?', batchId)
      if (state !== 'applied' && state !== 'partial') throw new RpcError('CONFLICT', t('core.fileops.cannotUndo', { state: state ?? '' }))
      const label = t('core.fileops.undoLabel', { label: `${b.label.charAt(0).toLowerCase()}${b.label.slice(1)}` })
      const o = moves ? await executeMove(batchId, 'reverse', label) : runBatch(core.sql.db, batchId, 'reverse')
      afterRun(o, 'undo', moves)
      return result(o, 0, label)
    },
    { moves }
  )
}

interface UndoneRow {
  file_id: number | null
  photo_id: number | null
  role: string | null
  from_path: string
  to_path: string
}

const ROLES: readonly string[] = ['primary', 'sidecar_xmp', 'sidecar_other'] satisfies FileRole[]

/** Redo after undo: a new batch replaying the undone renames/moves. */
export async function redoBatch(batchId: number): Promise<FileOpResultDTO> {
  const b = core.sql.get<{ label: string; template: string | null; op: BatchOp }>(`SELECT label, template, op FROM file_ops_batches WHERE id = ?`, batchId)
  if (!b) throw new RpcError('NOT_FOUND', t('core.fileops.batchNotFound'))
  const moves = b.op === 'move'
  return exclusive(
    async () => {
      const rows = core.sql.all<UndoneRow>(
        `SELECT file_id, photo_id, role, from_path, to_path FROM file_ops_journal WHERE batch_id = ? AND op = ? AND status = 'undone' ORDER BY id`,
        batchId,
        b.op
      )
      const ops: PlannedOp[] = rows
        .filter((r) => r.file_id !== null && r.photo_id !== null)
        .map((r) => ({
          fileId: r.file_id!,
          photoId: r.photo_id!,
          role: ROLES.includes(r.role ?? '') ? (r.role as FileRole) : 'primary',
          from: r.from_path,
          to: r.to_path
        }))
      if (!ops.length)
        return { batchId: null, done: 0, failed: 0, skipped: 0, state: 'noop', errors: [], label: t('core.fileops.nothingToRedo'), cancelled: false }
      const options = moves ? { removeEmpty: moveOptions(batchId).removeEmpty, createdDirs: [] } : null
      const id = createBatch(core.sql.db, { op: b.op, label: b.label, template: b.template, ops, options })
      const o = moves ? await executeMove(id, 'forward', b.label) : runBatch(core.sql.db, id, 'forward')
      afterRun(o, moves ? 'organize' : 'rename', moves)
      return result(o, 0, b.label)
    },
    { moves }
  )
}

interface BatchRow {
  id: number
  op: BatchOp
  label: string
  template: string | null
  item_count: number
  state: string
  error: string | null
  created_at: number
  finished_at: number | null
  undone_at: number | null
  applied: number
}

export function listBatches(limit = 50): FileOpsBatchDTO[] {
  const rows = core.sql.all<BatchRow>(
    `SELECT b.id, b.op, b.label, b.template, b.item_count, b.state, b.error, b.created_at, b.finished_at, b.undone_at,
       (SELECT count(*) FROM file_ops_journal j WHERE j.batch_id = b.id AND j.op = b.op AND j.status = 'applied') AS applied
     FROM file_ops_batches b ORDER BY b.created_at DESC, b.id DESC LIMIT ?`,
    limit
  )
  const samples = core.sql.q<{ from_path: string; to_path: string }>(
    `SELECT from_path, to_path FROM file_ops_journal WHERE batch_id = ? AND op = ? AND role = 'primary' ORDER BY id LIMIT 3`
  )
  const roots = core.sql.col<string>(`SELECT current_path FROM roots WHERE status <> 'removed'`).sort((a, b) => b.length - a.length)
  /** Renames show file names; moves show paths inside their library folder. */
  const shown = (p: string, op: BatchOp) => {
    if (op === 'rename') return p.split(/[\\/]/).pop() ?? p
    const root = roots.find((r) => inside(p, r))
    return root ? relative(root, p).split(sep).join('/') : p
  }
  return rows.map((r) => ({
    id: r.id,
    op: r.op,
    label: r.label,
    template: r.template,
    count: r.item_count,
    state: r.state,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    undoneAt: r.undone_at,
    applied: r.applied,
    canUndo: (r.state === 'applied' || r.state === 'partial') && r.applied > 0,
    samples: samples.all(r.id, r.op).map((s) => ({ from: shown(s.from_path, r.op), to: shown(s.to_path, r.op) }))
  }))
}
