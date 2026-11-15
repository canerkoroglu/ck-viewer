import { stat } from 'node:fs/promises'
import { RpcError } from '@shared/rpc'
import type { HandlerModule } from '@shared/contract'
import type { ImportKind, ImportOptions, ImportPreviewDTO, ImportResultStats, ImportRunDTO, ImportRunStatus } from '@shared/contract/importers'
import { core } from '../ctx'
import { pushUndo } from '../undo'
import { setExternalJob } from '../scheduler'
import { addToAlbum, assignTags, createAlbum, createAlbumFolder, ensureTagPath } from '../tags-api'
import { refreshFaceCounts, seedNamedFaces } from '../faces/seed'
import { openSourceSnapshot } from '../importers/open'
import { readLightroom } from '../importers/lightroom'
import { readDigikam } from '../importers/digikam'
import { buildPlan, type ImportPlan } from '../importers/plan'
import { applyPlan, emptyRecord, revertApplied, type AppliedRecord, type ImportSinks } from '../importers/apply'
import { log } from '../../node/log'

/** Lightroom/digiKam importers — feature module (handlers + init). */

const sinks: ImportSinks = { ensureTagPath, assignTags, createAlbum, createAlbumFolder, addToAlbum, seedNamedFaces, refreshFaceCounts }
const KIND_LABEL: Record<ImportKind, string> = { lightroom: 'Lightroom', digikam: 'digiKam' }
const JOB_KIND = 'import'
/** Previewed plans kept in memory for `importers.apply({runId})` (a few: each holds the whole source catalog). */
const plans = new Map<number, ImportPlan>()
const MAX_PLANS = 3
let busy = false

interface RunRow {
  id: number
  kind: ImportRunDTO['kind']
  source_path: string
  stats_json: string
  status: ImportRunStatus
  created_at: number
  finished_at: number | null
}

interface StoredStats {
  preview?: ImportPreviewDTO
  options?: ImportOptions
  result?: ImportResultStats
  error?: string
}

function progress(kind: ImportKind, done: number, total: number, message: string): void {
  core.emit('import.progress', { kind, done, total, message })
  setExternalJob(JOB_KIND, { label: `Import from ${KIND_LABEL[kind]}`, done, total, failed: 0, rate: 0, etaSec: null, state: 'running' })
}

async function resolveFile(token: string): Promise<string> {
  const path = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!path) throw new RpcError('PERMISSION', 'File access token expired; choose the catalog again')
  // Missing/unreadable path is reported as "not a catalog file" just below.
  const s = await stat(path).catch(() => null)
  if (!s?.isFile()) throw new RpcError('VALIDATION', 'Not a catalog file')
  return path
}

function storeRun(id: number, status: ImportRunStatus, stats: StoredStats, finished: boolean): void {
  core.sql
    .q(`UPDATE import_runs SET status = ?, stats_json = ?, finished_at = CASE WHEN ? THEN ? ELSE finished_at END WHERE id = ?`)
    .run(status, JSON.stringify(stats), finished ? 1 : 0, Date.now(), id)
}

function setStatus(id: number, status: ImportRunStatus): void {
  core.sql.q(`UPDATE import_runs SET status = ? WHERE id = ?`).run(status, id)
}

function runDto(r: RunRow): ImportRunDTO {
  let s: StoredStats = {}
  try {
    s = JSON.parse(r.stats_json) as StoredStats // written only by storeRun/preview in this module
  } catch {
    /* corrupt row: show without stats */
  }
  return {
    id: r.id,
    kind: r.kind,
    sourcePath: r.source_path,
    status: r.status,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    preview: s.preview ?? null,
    options: s.options ?? null,
    result: s.result ?? null,
    error: s.error ?? null
  }
}

const getRun = (id: number): ImportRunDTO => {
  const r = core.sql.get<RunRow>(`SELECT * FROM import_runs WHERE id = ?`, id)
  if (!r) throw new RpcError('NOT_FOUND', 'Import run not found')
  return runDto(r)
}

async function preview(kind: ImportKind, pathToken: string): Promise<ImportPreviewDTO> {
  const path = await resolveFile(pathToken)
  progress(kind, 0, 0, 'Reading catalog…')
  const src = openSourceSnapshot(path)
  let plan: ImportPlan
  try {
    const catalog = kind === 'lightroom' ? readLightroom(src.db, path) : readDigikam(src.db, path)
    progress(kind, 0, 0, `Matching ${catalog.images.length.toLocaleString('en-US')} photos…`)
    plan = buildPlan(catalog, core.sql.db)
  } finally {
    src.close()
  }
  const id = Number(
    core.sql.q(`INSERT INTO import_runs(kind, source_path, stats_json, status, created_at) VALUES (?, ?, '{}', 'preview', ?)`).run(kind, path, Date.now())
      .lastInsertRowid
  )
  const dto: ImportPreviewDTO = { ...plan.preview, runId: id }
  storeRun(id, 'preview', { preview: dto }, false)
  plans.set(id, plan)
  for (const k of plans.keys()) if (plans.size > MAX_PLANS) plans.delete(k)
  return dto
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (busy) throw new RpcError('CONFLICT', 'Another import is running')
  busy = true
  try {
    return await fn()
  } finally {
    busy = false
    setExternalJob(JOB_KIND, null)
  }
}

async function apply(runId: number, opts: ImportOptions): Promise<ImportRunDTO> {
  const plan = plans.get(runId)
  if (!plan) throw new RpcError('NOT_FOUND', 'This preview has expired; choose the catalog again')
  const { kind } = plan.catalog
  const base: StoredStats = { preview: { ...plan.preview, runId }, options: opts }
  setStatus(runId, 'running')
  let rec: AppliedRecord = emptyRecord()
  const onProgress = (done: number, total: number, message: string) => progress(kind, done, total, message)
  try {
    await applyPlan(plan, opts, sinks, rec, onProgress)
    storeRun(runId, 'done', { ...base, result: rec.stats }, true)
  } catch (err) {
    log.error('import failed', err)
    storeRun(runId, 'failed', { ...base, result: rec.stats, error: err instanceof Error ? err.message : String(err) }, true)
  }
  if (rec.touched.size || rec.createdAlbums.length || rec.addedAlbumItems.length || rec.createdTags.length) {
    pushUndo({
      label: `Import from ${KIND_LABEL[kind]}`,
      undo: async () => {
        await revertApplied(rec, sinks)
        setStatus(runId, 'undone')
      },
      redo: async () => {
        rec = emptyRecord()
        await applyPlan(plan, opts, sinks, rec, onProgress)
        setExternalJob(JOB_KIND, null)
        storeRun(runId, 'done', { ...base, result: rec.stats }, true)
      }
    })
  }
  progress(kind, plan.items.length, plan.items.length, 'Done')
  return getRun(runId)
}

export const handlers: HandlerModule = {
  'importers.preview': ({ kind, pathToken }) => exclusive(() => preview(kind, pathToken)),

  'importers.apply': ({ runId, kind, pathToken, options }) =>
    exclusive(async () => {
      if (runId !== undefined) return apply(runId, options)
      if (!kind || !pathToken) throw new RpcError('VALIDATION', 'runId or kind + pathToken required')
      return apply((await preview(kind, pathToken)).runId, options)
    }),

  'importers.history': ({ limit }) =>
    core.sql.all<RunRow>(`SELECT * FROM import_runs WHERE kind IN ('lightroom', 'digikam') ORDER BY id DESC LIMIT ?`, limit ?? 50).map(runDto)
}

export function init(): void {
  // Runs interrupted by a crash/quit stay 'running' forever otherwise.
  core.sql.q(`UPDATE import_runs SET status = 'failed', finished_at = ? WHERE status = 'running'`).run(Date.now())
}
