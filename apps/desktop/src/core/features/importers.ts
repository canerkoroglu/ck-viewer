import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type {
  ImportKind,
  ImportOptions,
  ImportPreviewDTO,
  ImportResultStats,
  ImportRunDTO,
  ImportRunStatus,
  PhotosLibraryDTO
} from '@shared/contract/importers'
import { core } from '../ctx'
import { pushUndo } from '../undo'
import { enqueue, JobCancelled, startJob, type JobHandle } from '../scheduler'
import { isScanning, scanSettled } from '../scanner'
import { addToAlbum, assignTags, createAlbum, createAlbumFolder, ensureTagPath } from '../tags-api'
import { refreshFaceCounts, seedNamedFaces } from '../faces/seed'
import { locationsChanged } from '../geo/locations'
import { insideLibraryBundle } from '../protected'
import { fullDiskAccessError, isAccessDenied, openSourceSnapshot } from '../importers/open'
import { readLightroom } from '../importers/lightroom'
import { readDigikam } from '../importers/digikam'
import { originalsDirOf, photosDatabaseOf, readApplePhotos } from '../importers/applephotos'
import { buildPlan, type ImportPlan } from '../importers/plan'
import { applyPlan, emptyRecord, parseRecord, revertApplied, serializeRecord, type AppliedRecord, type ImportSinks } from '../importers/apply'
import { addRootAt, skippedBy } from './library'
import { log } from '../../node/log'
import { isInside, relInside } from '../../node/volumes'

/** Lightroom / digiKam / Apple Photos importers — feature module (handlers + init). */

const sinks: ImportSinks = {
  ensureTagPath,
  assignTags,
  createAlbum,
  createAlbumFolder,
  addToAlbum,
  seedNamedFaces,
  refreshFaceCounts,
  locationsChanged(ids) {
    locationsChanged(ids)
    try {
      enqueue('geocode', ids, true)
    } catch (err) {
      // No geocode task registered (no dataset): places are filled in by the next geocode sweep.
      log.warn('geocode enqueue failed', String(err))
    }
  }
}
const KIND_LABEL: Record<ImportKind, string> = { lightroom: 'Lightroom', digikam: 'digiKam', applephotos: 'Apple Photos' }
const JOB_KIND = 'import'
/** Previewed plans kept in memory for `importers.apply({runId})` (a few: each holds the whole source catalog). */
const plans = new Map<number, ImportPlan>()
const MAX_PLANS = 3
/** How often a running import persists its undo record (a crash mid-import keeps what was applied undoable). */
const SAVE_EVERY_MS = 10_000
let busy = false

interface RunRow {
  id: number
  kind: ImportRunDTO['kind']
  source_path: string
  stats_json: string
  status: ImportRunStatus
  created_at: number
  finished_at: number | null
  can_undo: number
}

/** Run columns without `applied_json` itself (it can be megabytes). */
const RUN_COLS = `id, kind, source_path, stats_json, status, created_at, finished_at, applied_json IS NOT NULL AS can_undo`

interface StoredStats {
  preview?: ImportPreviewDTO
  options?: ImportOptions
  result?: ImportResultStats
  error?: string
  /** Set by undo: recorded rows it left in place (see `ImportRunDTO.undoKept`). */
  undoKept?: number
}

function parseStats(json: string): StoredStats {
  try {
    return JSON.parse(json) as StoredStats // written only by storeRun/preview/undoRun in this module
  } catch {
    return {} // corrupt row: show without stats
  }
}

function progress(job: JobHandle, kind: ImportKind, done: number, total: number, message: string): void {
  core.emit('import.progress', { kind, done, total, message })
  job.update({ label: t('core.importers.jobs.importFrom', { app: KIND_LABEL[kind] }), done, total })
}

/** stat() that reports a macOS privacy refusal as the Full Disk Access error and anything else as "missing". */
async function statOrNull(path: string) {
  try {
    return await stat(path)
  } catch (err) {
    if (isAccessDenied(err)) throw fullDiskAccessError()
    return null // missing: reported as "not a catalog / Photos library" by the caller
  }
}

/** Redeem a path token: a catalog file, or (Apple Photos) a `.photoslibrary` bundle folder. */
async function resolveSource(token: string, kind: ImportKind): Promise<string> {
  const path = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!path) throw new RpcError('PERMISSION', t('core.importers.errors.tokenExpired'))
  const s = await statOrNull(path)
  if (kind === 'applephotos') {
    if (!s?.isDirectory() || !(await statOrNull(photosDatabaseOf(path)))?.isFile()) throw new RpcError('VALIDATION', t('core.importers.errors.notApplePhotos'))
    return path
  }
  if (!s?.isFile()) throw new RpcError('VALIDATION', t('core.importers.errors.notCatalog'))
  return path
}

/**
 * Where the Photos library's originals are catalogued: a library folder at (or inside the bundle above) the originals
 * folder, or an enclosing library folder whose scan patterns walk into the bundle. An enclosing folder that skips the
 * bundle (`*.photoslibrary` is excluded by default) does not count: the originals can then be added as their own
 * read-only library folder (`importers.addLibraryRoot`).
 */
function photosLibraryInfo(bundle: string): PhotosLibraryDTO {
  const originalsPath = originalsDirOf(bundle)
  const hit = core.sql
    .all<{ id: number; current_path: string; display_name: string }>(`SELECT id, current_path, display_name FROM roots WHERE status <> 'removed'`)
    .filter((r) => isInside(r.current_path, originalsPath))
    .sort((a, b) => b.current_path.length - a.current_path.length)[0]
  const own = !!hit && insideLibraryBundle(hit.current_path)
  const enclosing = !!hit && !own && !skippedBy(relInside(hit.current_path, originalsPath) ?? '')
  const root = own || enclosing ? hit : null
  return {
    originalsPath,
    rootId: root?.id ?? null,
    rootName: root?.display_name ?? null,
    scanning: root ? isScanning(root.id) : false,
    enclosingRoot: enclosing ? hit.display_name : null
  }
}

function previewDto(plan: ImportPlan, runId: number): ImportPreviewDTO {
  const dto: ImportPreviewDTO = { ...plan.preview, runId }
  if (plan.catalog.kind === 'applephotos') dto.photosLibrary = photosLibraryInfo(plan.catalog.path)
  return dto
}

/** Wait for a library folder's scan, reporting the photos found so far. */
async function waitForScan(job: JobHandle, kind: ImportKind, rootId: number): Promise<void> {
  const report = () => {
    const count = core.sql.val(`SELECT coalesce(sum(photo_count), 0) AS n FROM folders WHERE root_id = ?`, rootId) ?? 0
    progress(job, kind, 0, 0, t('core.importers.progress.scanning', { count }))
  }
  report()
  const timer = setInterval(report, 1000)
  try {
    await scanSettled(rootId)
  } finally {
    clearInterval(timer)
  }
}

function storeRun(id: number, status: ImportRunStatus, stats: StoredStats, finished: boolean): void {
  core.sql
    .q(`UPDATE import_runs SET status = ?, stats_json = ?, finished_at = CASE WHEN ? THEN ? ELSE finished_at END WHERE id = ?`)
    .run(status, JSON.stringify(stats), finished ? 1 : 0, Date.now(), id)
}

function setStatus(id: number, status: ImportRunStatus): void {
  core.sql.q(`UPDATE import_runs SET status = ? WHERE id = ?`).run(status, id)
}

const hasChanges = (rec: AppliedRecord) =>
  rec.touched.size > 0 || rec.createdAlbums.length > 0 || rec.addedAlbumItems.length > 0 || rec.createdTags.length > 0 || rec.createdPeople.length > 0

function saveApplied(id: number, rec: AppliedRecord): void {
  core.sql.q(`UPDATE import_runs SET applied_json = ? WHERE id = ?`).run(hasChanges(rec) ? serializeRecord(rec) : null, id)
}

function runDto(r: RunRow): ImportRunDTO {
  const s = parseStats(r.stats_json)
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
    error: s.error ?? null,
    canUndo: !!r.can_undo && r.status !== 'undone',
    undoKept: s.undoKept ?? 0
  }
}

const getRun = (id: number): ImportRunDTO => {
  const r = core.sql.get<RunRow>(`SELECT ${RUN_COLS} FROM import_runs WHERE id = ?`, id)
  if (!r) throw new RpcError('NOT_FOUND', t('core.importers.errors.runNotFound'))
  return runDto(r)
}

async function preview(job: JobHandle, kind: ImportKind, pathToken: string): Promise<ImportPreviewDTO> {
  const path = await resolveSource(pathToken, kind)
  progress(job, kind, 0, 0, t('core.importers.progress.reading'))
  const src = openSourceSnapshot(kind === 'applephotos' ? photosDatabaseOf(path) : path)
  let plan: ImportPlan
  try {
    const catalog = kind === 'lightroom' ? readLightroom(src.db, path) : kind === 'digikam' ? readDigikam(src.db, path) : readApplePhotos(src.db, path)
    progress(job, kind, 0, 0, t('core.importers.progress.matching', { count: catalog.images.length }))
    plan = buildPlan(catalog, core.sql.db)
  } finally {
    src.close()
  }
  const id = Number(
    core.sql.q(`INSERT INTO import_runs(kind, source_path, stats_json, status, created_at) VALUES (?, ?, '{}', 'preview', ?)`).run(kind, path, Date.now())
      .lastInsertRowid
  )
  const dto = previewDto(plan, id)
  storeRun(id, 'preview', { preview: dto }, false)
  plans.set(id, plan)
  for (const k of plans.keys()) if (plans.size > MAX_PLANS) plans.delete(k)
  return dto
}

/** The in-memory plan of a run that is still a preview. */
function previewPlan(runId: number): ImportPlan {
  const plan = plans.get(runId)
  if (!plan || getRun(runId).status !== 'preview') throw new RpcError('NOT_FOUND', t('core.importers.errors.previewExpired'))
  return plan
}

/** Match a previewed source against the library again (after its library folder was added or scanned). */
async function rematch(job: JobHandle, runId: number): Promise<ImportPreviewDTO> {
  const { catalog } = previewPlan(runId)
  if (catalog.kind === 'applephotos') {
    const info = photosLibraryInfo(catalog.path)
    if (info.rootId !== null) await waitForScan(job, catalog.kind, info.rootId)
  }
  progress(job, catalog.kind, 0, 0, t('core.importers.progress.matching', { count: catalog.images.length }))
  const plan = buildPlan(catalog, core.sql.db)
  plans.set(runId, plan)
  const dto = previewDto(plan, runId)
  storeRun(runId, 'preview', { preview: dto }, false)
  return dto
}

/**
 * Apple Photos: catalog the library's originals in place as a read-only library folder (no sidecars, renames, moves or
 * trash inside the bundle: core/protected.ts), wait for its scan, and match again.
 */
async function addLibraryRoot(job: JobHandle, runId: number): Promise<ImportPreviewDTO> {
  const { catalog } = previewPlan(runId)
  if (catalog.kind !== 'applephotos') throw new RpcError('VALIDATION', t('core.importers.errors.notApplePhotos'))
  const info = photosLibraryInfo(catalog.path)
  if (info.rootId === null) {
    if (!existsSync(info.originalsPath)) throw new RpcError('VALIDATION', t('core.importers.errors.noOriginals'))
    await addRootAt(info.originalsPath, { nestedBundle: true })
  }
  return rematch(job, runId)
}

/** One import operation at a time, shown in the job center (pause between batches, cancel keeps what was applied undoable). */
async function exclusive<T>(fn: (job: JobHandle) => Promise<T>): Promise<T> {
  if (busy) throw new RpcError('CONFLICT', t('core.importers.errors.busy'))
  busy = true
  const job = startJob(JOB_KIND, { label: t('core.importers.jobs.import') })
  try {
    return await fn(job)
  } finally {
    busy = false
    job.end()
  }
}

/** Applies the plan into `rec`, persisting the undo record along the way; throws JobCancelled when cancelled. */
async function applyRecorded(job: JobHandle, runId: number, plan: ImportPlan, opts: ImportOptions, rec: AppliedRecord): Promise<void> {
  const { kind } = plan.catalog
  let savedAt = Date.now()
  try {
    await applyPlan(
      plan,
      opts,
      sinks,
      rec,
      (done, total, message) => progress(job, kind, done, total, message),
      async () => {
        if (Date.now() - savedAt > SAVE_EVERY_MS) {
          saveApplied(runId, rec)
          savedAt = Date.now()
        }
        await job.checkpoint()
      }
    )
  } finally {
    saveApplied(runId, rec)
  }
}

async function apply(job: JobHandle, runId: number, opts: ImportOptions): Promise<ImportRunDTO> {
  const previewed = plans.get(runId)
  if (!previewed) throw new RpcError('NOT_FOUND', t('core.importers.errors.previewExpired'))
  const { kind } = previewed.catalog
  // Apple Photos: the originals folder may have been added / scanned since the preview, so match what is there now.
  const plan = kind === 'applephotos' ? buildPlan(previewed.catalog, core.sql.db) : previewed
  plans.set(runId, plan)
  const base: StoredStats = { preview: previewDto(plan, runId), options: opts }
  setStatus(runId, 'running')
  const rec = emptyRecord()
  try {
    await applyRecorded(job, runId, plan, opts, rec)
    storeRun(runId, 'done', { ...base, result: rec.stats }, true)
  } catch (err) {
    const cancelled = err instanceof JobCancelled
    if (!cancelled) log.error('import failed', err)
    const error = cancelled ? t('core.importers.errors.cancelled') : err instanceof Error ? err.message : String(err)
    storeRun(runId, 'failed', { ...base, result: rec.stats, error }, true)
  }
  if (hasChanges(rec)) {
    pushUndo({
      label: t('core.importers.jobs.importFrom', { app: KIND_LABEL[kind] }),
      // Same lock as redo and the history's Undo: never revert between another import's batches.
      undo: () =>
        exclusive(async () => {
          // Already reverted from the import history: nothing left to undo.
          if (getRun(runId).canUndo) await undoRun(runId)
        }),
      redo: () =>
        exclusive(async (redoJob) => {
          const again = emptyRecord()
          setStatus(runId, 'running')
          await applyRecorded(redoJob, runId, plan, opts, again)
          storeRun(runId, 'done', { ...base, result: again.stats }, true)
        })
    })
  }
  progress(job, kind, plan.items.length, plan.items.length, t('core.importers.progress.done'))
  return getRun(runId)
}

/** Reverts a past run from its persisted record (Edit › Undo, or Undo in the import history after a restart). */
async function undoRun(runId: number): Promise<ImportRunDTO> {
  const row = core.sql.get<{ applied_json: string | null; status: ImportRunStatus; stats_json: string }>(
    `SELECT applied_json, status, stats_json FROM import_runs WHERE id = ?`,
    runId
  )
  if (!row) throw new RpcError('NOT_FOUND', t('core.importers.errors.runNotFound'))
  const rec = row.status === 'undone' ? null : parseRecord(row.applied_json)
  if (!rec) throw new RpcError('CONFLICT', t('core.importers.errors.nothingToUndo'))
  const kept = await revertApplied(rec, sinks)
  const stats: StoredStats = { ...parseStats(row.stats_json), undoKept: kept }
  core.sql.q(`UPDATE import_runs SET status = 'undone', applied_json = NULL, stats_json = ? WHERE id = ?`).run(JSON.stringify(stats), runId)
  log.info('import undone', { runId, kept, legacy: rec.legacy })
  return getRun(runId)
}

export const handlers: HandlerModule = {
  'importers.preview': ({ kind, pathToken }) => exclusive((job) => preview(job, kind, pathToken)),

  'importers.apply': ({ runId, kind, pathToken, options }) =>
    exclusive(async (job) => {
      if (runId !== undefined) return apply(job, runId, options)
      if (!kind || !pathToken) throw new RpcError('VALIDATION', 'runId or kind + pathToken required')
      return apply(job, (await preview(job, kind, pathToken)).runId, options)
    }),

  'importers.addLibraryRoot': ({ runId }) => exclusive((job) => addLibraryRoot(job, runId)),

  'importers.rematch': ({ runId }) => exclusive((job) => rematch(job, runId)),

  'importers.history': ({ limit }) =>
    core.sql
      .all<RunRow>(`SELECT ${RUN_COLS} FROM import_runs WHERE kind IN ('lightroom', 'digikam', 'applephotos') ORDER BY id DESC LIMIT ?`, limit ?? 50)
      .map(runDto),

  'importers.undo': ({ runId }) => exclusive(() => undoRun(runId))
}

export function init(): void {
  // Runs interrupted by a crash/quit stay 'running' forever otherwise (their saved record stays undoable).
  core.sql.q(`UPDATE import_runs SET status = 'failed', finished_at = ? WHERE status = 'running'`).run(Date.now())
}
