import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { RpcError } from '@shared/rpc'
import type { FileOpResultDTO, FileOpsBatchDTO, RenameItemDTO, RenameOptions, RenamePreviewDTO } from '@shared/contract/fileops'
import { core } from '../ctx'
import { isScanning } from '../scanner'
import { notifyChanged } from '../tasks/media-tasks'
import { pushUndo } from '../undo'
import { chunks, qs } from '../util'
import { createBatch, runBatch, type PlannedOp, type RunOutcome } from './journal'
import { assignSequence, parseTemplate, planNames, renderStem, splitName, TemplateError, type PlanInput, type PlanOutput } from './template'

/** Batch rename (LIB-08): planning from the catalog, journaled execution, undo/redo. */

interface ItemRow {
  photo_id: number
  file_id: number
  name: string
  file_status: string
  folder_id: number
  rel_path: string
  root_path: string
  root_status: string
  read_only: number
  taken_local: number | null
  camera_make: string | null
  camera_model: string | null
  rating: number
  city: string | null
}

interface SidecarRow {
  id: number
  photo_id: number
  folder_id: number
  name: string
}

const ITEM_SQL = `
  SELECT p.id AS photo_id, f.id AS file_id, f.name, f.status AS file_status, d.id AS folder_id, d.rel_path,
         r.current_path AS root_path, r.status AS root_status, r.read_only, p.taken_local,
         m.camera_make, m.camera_model, p.rating, l.city
  FROM photos p
  JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
  JOIN folders d ON d.id = f.folder_id
  JOIN roots r ON r.id = d.root_id
  LEFT JOIN photo_metadata m ON m.photo_id = p.id
  LEFT JOIN photo_location l ON l.photo_id = p.id
  WHERE p.id IN `

export interface RenamePlan {
  outputs: PlanOutput[]
  items: Map<number, ItemRow>
}

const folderAbs = (r: ItemRow) => (r.rel_path ? join(r.root_path, r.rel_path) : r.root_path)

function blockedReason(r: ItemRow): string | undefined {
  if (r.root_status !== 'online') return 'Library folder is offline'
  if (r.read_only) return 'Library folder is read-only'
  if (r.file_status !== 'present') return 'File is missing'
  return undefined
}

/** Make prefixes like "Canon Canon EOS R5" read naturally: drop the make when the model already starts with it. */
function cameraName(make: string | null, model: string | null): string | null {
  if (!model) return make
  if (make && !model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase())) return `${make.split(' ')[0]} ${model}`
  return model
}

export function planRename(ids: number[], opts: RenameOptions): RenamePlan {
  const parts = parseTemplate(opts.template)
  const rows: ItemRow[] = []
  const sidecars = new Map<number, SidecarRow[]>()
  for (const c of chunks(ids)) {
    rows.push(...core.sql.db.prepare<unknown[], ItemRow>(`${ITEM_SQL}(${qs(c.length)})`).all(...c))
    const sc = core.sql.db
      .prepare<unknown[], SidecarRow>(
        `SELECT id, photo_id, folder_id, name FROM files WHERE role = 'sidecar_xmp' AND status = 'present' AND photo_id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const s of sc) sidecars.set(s.photo_id, [...(sidecars.get(s.photo_id) ?? []), s])
  }
  if (opts.sort === 'selection') {
    const pos = new Map(ids.map((id, i) => [id, i]))
    rows.sort((a, b) => pos.get(a.photo_id)! - pos.get(b.photo_id)!)
  } else if (opts.sort === 'name') {
    rows.sort((a, b) => a.rel_path.localeCompare(b.rel_path) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  } else {
    rows.sort((a, b) => (a.taken_local ?? Infinity) - (b.taken_local ?? Infinity) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  }
  const seq = assignSequence(
    rows.map((r) => ({ key: r.file_id, group: opts.keepPairs ? `${r.folder_id}/${splitName(r.name).stem.toLowerCase()}` : String(r.file_id) })),
    opts.start
  )
  const inputs: PlanInput[] = rows.map((r) => {
    const { stem, ext } = splitName(r.name)
    const desiredStem = renderStem(parts, {
      stem,
      ext,
      taken: r.taken_local,
      camera: cameraName(r.camera_make, r.camera_model),
      make: r.camera_make,
      rating: r.rating,
      city: r.city,
      seq: seq.get(r.file_id)!
    })
    return {
      key: r.file_id,
      folder: r.folder_id,
      from: r.name,
      desiredStem,
      ext,
      sidecars: (sidecars.get(r.photo_id) ?? []).filter((s) => s.folder_id === r.folder_id).map((s) => ({ key: s.id, from: s.name })),
      blocked: blockedReason(r)
    }
  })
  const byFolder = new Map(rows.map((r) => [r.folder_id, r]))
  const occupied = (folder: string | number): string[] => {
    const r = byFolder.get(Number(folder))!
    const names = core.sql.col<string>('SELECT name FROM files WHERE folder_id = ?', r.folder_id)
    if (r.root_status === 'online') {
      try {
        names.push(...readdirSync(folderAbs(r)))
      } catch {
        // Folder vanished or unreadable: plan against catalog names only.
      }
    }
    return names
  }
  return { outputs: planNames(inputs, occupied, { onConflict: opts.onConflict }), items: new Map(rows.map((r) => [r.file_id, r])) }
}

export function previewRename(ids: number[], opts: RenameOptions, limit = 50): RenamePreviewDTO {
  const empty: RenamePreviewDTO = { total: ids.length, rename: 0, unchanged: 0, resolved: 0, skipped: 0, blocked: 0, items: [] }
  let plan: RenamePlan
  try {
    plan = planRename(ids, opts)
  } catch (e) {
    if (e instanceof TemplateError) return { ...empty, error: e.message }
    throw e
  }
  const out = { ...empty, total: plan.outputs.length }
  const items: RenameItemDTO[] = []
  const notable: RenameItemDTO[] = []
  for (const o of plan.outputs) {
    out[o.status]++
    const dto: RenameItemDTO = {
      photoId: plan.items.get(o.key)!.photo_id,
      from: o.from,
      to: o.to,
      status: o.status,
      reason: o.reason,
      sidecars: o.sidecars.length
    }
    if (items.length < limit) items.push(dto)
    else if (o.status !== 'rename' && o.status !== 'unchanged' && notable.length < 200) notable.push(dto)
  }
  out.items = [...items, ...notable]
  return out
}

let busy = false
async function exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
  if (busy) throw new RpcError('CONFLICT', 'Another file operation is running')
  busy = true
  try {
    // Let a running scan settle so it doesn't race renamed names (bounded wait).
    for (let i = 0; i < 150 && isScanning(); i++) await sleep(200)
    return await fn()
  } finally {
    busy = false
  }
}

function afterRun(o: RunOutcome, op: 'rename' | 'undo'): void {
  if (o.photoIds.length) {
    const ins = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
    core.sql.tx(() => {
      for (const id of o.photoIds) ins.run(id)
    })
    notifyChanged(o.photoIds)
    core.emit('query.invalidated', { reason: 'rename' })
  }
  core.emit('fileops.progress', { op, done: o.done, total: o.done + o.failed, message: o.state })
  core.emit('fileops.changed', {})
}

function result(o: RunOutcome, skipped: number, label: string): FileOpResultDTO {
  return { batchId: o.batchId, done: o.done, failed: o.failed, skipped, state: o.state, errors: o.errors.slice(0, 50), label }
}

function registerUndo(batchId: number, label: string): void {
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

export function applyRename(ids: number[], opts: RenameOptions): Promise<FileOpResultDTO> {
  return exclusive(() => {
    const plan = planRename(ids, opts)
    const ops: PlannedOp[] = []
    let photos = 0
    for (const o of plan.outputs) {
      if (o.status !== 'rename' && o.status !== 'resolved') continue
      const r = plan.items.get(o.key)!
      const dir = folderAbs(r)
      photos++
      ops.push({ fileId: o.key, photoId: r.photo_id, role: 'primary', from: join(dir, o.from), to: join(dir, o.to) })
      for (const s of o.sidecars) ops.push({ fileId: s.key, photoId: r.photo_id, role: 'sidecar_xmp', from: join(dir, s.from), to: join(dir, s.to) })
    }
    const skipped = plan.outputs.length - photos
    if (!ops.length) return { batchId: null, done: 0, failed: 0, skipped, state: 'noop', errors: [], label: 'Nothing to rename' }
    const label = `Rename ${photos} ${photos === 1 ? 'file' : 'files'}`
    const batchId = createBatch(core.sql.db, { label, template: opts.template, ops })
    core.emit('fileops.progress', { op: 'rename', done: 0, total: ops.length, message: label })
    const o = runBatch(core.sql.db, batchId, 'forward')
    afterRun(o, 'rename')
    if (o.done) registerUndo(batchId, label)
    return result(o, skipped, label)
  })
}

export function undoBatch(batchId: number): Promise<FileOpResultDTO> {
  return exclusive(() => {
    const b = core.sql.get<{ label: string; state: string }>(`SELECT label, state FROM file_ops_batches WHERE id = ?`, batchId)
    if (!b) throw new RpcError('NOT_FOUND', 'File operation not found')
    if (b.state !== 'applied' && b.state !== 'partial') throw new RpcError('CONFLICT', `This operation can't be undone (${b.state})`)
    const label = `Undo ${b.label.charAt(0).toLowerCase()}${b.label.slice(1)}`
    const o = runBatch(core.sql.db, batchId, 'reverse')
    afterRun(o, 'undo')
    return result(o, 0, label)
  })
}

interface UndoneRow {
  file_id: number | null
  photo_id: number | null
  role: string | null
  from_path: string
  to_path: string
}

/** Redo after undo: a new batch replaying the undone renames. */
export function redoBatch(batchId: number): Promise<FileOpResultDTO> {
  return exclusive(() => {
    const b = core.sql.get<{ label: string; template: string | null }>(`SELECT label, template FROM file_ops_batches WHERE id = ?`, batchId)
    if (!b) throw new RpcError('NOT_FOUND', 'File operation not found')
    const rows = core.sql.all<UndoneRow>(
      `SELECT file_id, photo_id, role, from_path, to_path FROM file_ops_journal WHERE batch_id = ? AND op = 'rename' AND status = 'undone' ORDER BY id`,
      batchId
    )
    const ops: PlannedOp[] = rows
      .filter((r) => r.file_id !== null && r.photo_id !== null)
      .map((r) => ({ fileId: r.file_id!, photoId: r.photo_id!, role: r.role === 'sidecar_xmp' ? 'sidecar_xmp' : 'primary', from: r.from_path, to: r.to_path }))
    if (!ops.length) return { batchId: null, done: 0, failed: 0, skipped: 0, state: 'noop', errors: [], label: 'Nothing to redo' }
    const id = createBatch(core.sql.db, { label: b.label, template: b.template, ops })
    const o = runBatch(core.sql.db, id, 'forward')
    afterRun(o, 'rename')
    return result(o, 0, b.label)
  })
}

interface BatchRow {
  id: number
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
    `SELECT b.*, (SELECT count(*) FROM file_ops_journal j WHERE j.batch_id = b.id AND j.op = 'rename' AND j.status = 'applied') AS applied
     FROM file_ops_batches b ORDER BY b.created_at DESC, b.id DESC LIMIT ?`,
    limit
  )
  const samples = core.sql.q<{ from_path: string; to_path: string }>(
    `SELECT from_path, to_path FROM file_ops_journal WHERE batch_id = ? AND op = 'rename' AND role = 'primary' ORDER BY id LIMIT 3`
  )
  return rows.map((r) => ({
    id: r.id,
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
    samples: samples.all(r.id).map((s) => ({
      from: s.from_path.split(/[\\/]/).pop() ?? s.from_path,
      to: s.to_path.split(/[\\/]/).pop() ?? s.to_path
    }))
  }))
}
