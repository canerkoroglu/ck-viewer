import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync, type Dirent } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { constants } from 'node:fs'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { mediaTypeOf } from '@shared/formats'
import type { IngestOptions, IngestPreviewDTO, IngestResultDTO, IngestSessionDTO } from '@shared/contract/ingest'
import { core } from '../ctx'
import { cancelJob, startJob } from '../scheduler'
import { setSetting, setting } from '../settings'
import { nameKey } from '../util'
import { TemplateError } from '../fileops/template'
import { insideLibraryBundle } from '../protected'
import { scanRoot } from '../scanner'
import { addRootAt } from '../features/library'
import type { MetadataRecord } from '../../media/metadata'
import { log } from '../../node/log'
import { localWall, planIngest, type PlannedCopy, type SourceFile } from './plan'

/**
 * Import from a card, camera or folder. A session keeps the folders the user picked (resolved from dialog tokens in
 * main, so paths never come from the renderer) and the source's file list with dates and cameras (read once).
 * Copies go to a temporary name in the target folder, are checked by size and renamed into place, so an interrupted
 * import never leaves a half-written photo under a real name. The source is only read; nothing is ever overwritten.
 */

interface Session {
  id: string
  source: string
  dest: string | null
  backup: string | null
  files: SourceFile[] | null
  at: number
}

const sessions = new Map<string, Session>()
const SESSION_TTL = 2 * 3600_000
const MAX_FILES = 100_000

const resolveToken = async (token: string): Promise<string> => {
  const p = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!p) throw new RpcError('PERMISSION', t('core.ingest.folderExpired'))
  return p
}

function session(id: string): Session {
  const s = sessions.get(id)
  if (!s) throw new RpcError('NOT_FOUND', t('core.ingest.sessionExpired'))
  s.at = Date.now()
  return s
}

function sweep(): void {
  const now = Date.now()
  for (const [id, s] of sessions) if (now - s.at > SESSION_TTL) sessions.delete(id)
}

interface RootRow {
  id: number
  current_path: string
}

/** The library root containing `path` (or equal to it). */
function rootOf(path: string): RootRow | null {
  const roots = core.sql.all<RootRow>(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)
  return roots.find((r) => path === r.current_path || path.startsWith(r.current_path + '/')) ?? null
}

function dto(s: Session): IngestSessionDTO {
  return {
    sessionId: s.id,
    source: s.source,
    sourceName: basename(s.source) || s.source,
    dest: s.dest,
    backup: s.backup,
    destInLibrary: !!s.dest && !!rootOf(s.dest)
  }
}

/** Destination must be a writable folder outside the source and outside Apple Photos / Aperture library bundles. */
function checkTarget(source: string, dir: string): void {
  if (dir === source || dir.startsWith(source + '/') || source.startsWith(dir + '/')) throw new RpcError('VALIDATION', t('core.ingest.destOverlapsSource'))
  if (insideLibraryBundle(dir)) throw new RpcError('PERMISSION', t('core.ingest.destProtected'))
}

export async function openSession(sourceToken: string): Promise<IngestSessionDTO> {
  sweep()
  const source = await resolveToken(sourceToken)
  if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new RpcError('VALIDATION', t('core.ingest.sourceNotFolder'))
  const last = setting('ingest.lastDest')
  let dest: string | null = last && existsSync(last) ? last : null
  if (dest) {
    try {
      checkTarget(source, dest)
    } catch {
      dest = null
    }
  }
  const s: Session = { id: randomUUID(), source, dest, backup: null, files: null, at: Date.now() }
  sessions.set(s.id, s)
  return dto(s)
}

export async function setDest(id: string, token: string): Promise<IngestSessionDTO> {
  const s = session(id)
  const dir = await resolveToken(token)
  checkTarget(s.source, dir)
  s.dest = dir
  return dto(s)
}

export async function setBackup(id: string, token: string | null): Promise<IngestSessionDTO> {
  const s = session(id)
  if (token === null) s.backup = null
  else {
    const dir = await resolveToken(token)
    checkTarget(s.source, dir)
    if (s.dest && (dir === s.dest || dir.startsWith(s.dest + '/') || s.dest.startsWith(dir + '/'))) {
      throw new RpcError('VALIDATION', t('core.ingest.backupOverlapsDest'))
    }
    s.backup = dir
  }
  return dto(s)
}

export function closeSession(id: string): void {
  sessions.delete(id)
}

const SKIP_DIRS = new Set(['.trashes', '.spotlight-v100', '.fseventsd', '.temporaryitems', '$recycle.bin', 'system volume information'])

/** Photos and videos on the source: under DCIM when there is one (cards, cameras, phones), else the whole folder. */
export function listSource(source: string): SourceFile[] {
  const dcim = readdirSync(source).find((n) => n.toUpperCase() === 'DCIM')
  const start = dcim && statSync(join(source, dcim)).isDirectory() ? join(source, dcim) : source
  const out: SourceFile[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > 12 || out.length >= MAX_FILES) return
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      log.warn('ingest: unreadable folder', { err: String(err) })
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('._')) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name.toLowerCase())) walk(p, depth + 1)
        continue
      }
      if (!e.isFile()) continue
      const ext = e.name.includes('.') ? e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase() : ''
      const mt = mediaTypeOf(ext)
      if (!mt) continue
      const st = statSync(p, { throwIfNoEntry: false })
      if (!st) continue
      out.push({
        path: p,
        rel: relative(source, p).split(sep).join('/'),
        name: e.name,
        size: st.size,
        mtimeMs: st.mtimeMs,
        mt,
        taken: null,
        make: null,
        model: null
      })
      if (out.length >= MAX_FILES) return
    }
  }
  walk(start, 0)
  return out
}

/** Capture dates and cameras from ExifTool (batched in Media); a file it can't read keeps its modification time. */
async function readDates(files: SourceFile[], onProgress?: (done: number) => void): Promise<void> {
  const BATCH = 48
  for (let i = 0; i < files.length; i += BATCH) {
    const part = files.slice(i, i + BATCH)
    try {
      const res = await core.media.call<(MetadataRecord | { error: string })[]>('metadata', { items: part.map((f) => ({ path: f.path, sidecar: null })) })
      res.forEach((r, j) => {
        if ('error' in r) return
        part[j].taken = r.takenLocal ?? null
        part[j].make = r.make
        part[j].model = r.model
      })
    } catch (err) {
      log.warn('ingest: metadata batch failed', { err: String(err) })
    }
    onProgress?.(Math.min(files.length, i + BATCH))
  }
}

async function filesOf(s: Session): Promise<SourceFile[]> {
  if (s.files) return s.files
  const files = listSource(s.source)
  const job = startJob('ingest', { label: t('core.ingest.reading', { count: files.length }), total: files.length, pausable: false })
  try {
    await readDates(files, (done) => job.update({ done }))
  } finally {
    job.end()
  }
  s.files = files
  return files
}

function planFor(s: Session, files: SourceFile[], o: IngestOptions): PlannedCopy[] {
  const inLib = core.sql.q<{ n: number }>(`SELECT 1 AS n FROM files WHERE name_fold = ? AND size = ? AND role = 'primary' AND status <> 'trashed' LIMIT 1`)
  const dirCache = new Map<string, Map<string, number>>()
  const destNames = (folder: string): Map<string, number> => {
    let m = dirCache.get(folder)
    if (m) return m
    m = new Map()
    const dir = s.dest ? join(s.dest, ...folder.split('/').filter(Boolean)) : null
    if (dir && existsSync(dir)) {
      for (const n of readdirSync(dir)) {
        const st = statSync(join(dir, n), { throwIfNoEntry: false })
        if (st?.isFile()) m.set(nameKey(n), st.size)
      }
    }
    dirCache.set(folder, m)
    return m
  }
  return planIngest(
    files,
    { folders: o.folders, rename: o.rename, skipDuplicates: o.skipDuplicates },
    { inLibrary: (n, size) => !!inLib.get(nameKey(n), size), destNames }
  )
}

const templateMessage = (err: unknown) => (err instanceof TemplateError ? err.message : null)

export async function preview(id: string, o: IngestOptions): Promise<IngestPreviewDTO> {
  const s = session(id)
  const files = await filesOf(s)
  const base: IngestPreviewDTO = {
    files: files.length,
    bytes: files.reduce((a, f) => a + f.size, 0),
    toCopy: 0,
    copyBytes: 0,
    inLibrary: 0,
    atDest: 0,
    raw: files.filter((f) => f.mt === 'raw').length,
    video: files.filter((f) => f.mt === 'video').length,
    folders: 0,
    firstTaken: null,
    lastTaken: null,
    sample: [],
    templateError: null
  }
  const takens = files.map((f) => f.taken ?? localWall(f.mtimeMs))
  if (takens.length) {
    base.firstTaken = Math.min(...takens)
    base.lastTaken = Math.max(...takens)
  }
  let plan: PlannedCopy[]
  try {
    plan = planFor(s, files, o)
  } catch (err) {
    const msg = templateMessage(err)
    if (msg === null) throw err
    return { ...base, templateError: msg }
  }
  const folders = new Set<string>()
  for (const p of plan) {
    if (p.status === 'inLibrary') base.inLibrary++
    else if (p.status === 'atDest') base.atDest++
    else {
      base.toCopy++
      base.copyBytes += p.file.size
      folders.add(p.folder)
      if (base.sample.length < 8) base.sample.push({ from: p.file.rel, to: p.folder ? `${p.folder}/${p.name}` : p.name })
    }
  }
  base.folders = folders.size
  return base
}

/** Copy to `.name.ck-part` next to the target, check the size, then rename into place without overwriting. */
async function copyChecked(src: string, size: number, dir: string, name: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  let target = join(dir, name)
  const tmp = join(dir, `.${name}.ck-part`)
  await copyFile(src, tmp, constants.COPYFILE_FICLONE)
  try {
    if ((await stat(tmp)).size !== size) throw new Error(t('core.ingest.sizeMismatch'))
    // The plan avoided existing names; something written there since gets a suffix instead of being replaced.
    for (let n = 2; existsSync(target); n++) {
      const dot = name.lastIndexOf('.')
      target = join(dir, dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`)
    }
    await rename(tmp, target)
    return target
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

let running = false

export async function run(id: string, o: IngestOptions): Promise<IngestResultDTO> {
  const s = session(id)
  if (!s.dest) throw new RpcError('VALIDATION', t('core.ingest.noDest'))
  if (running) throw new RpcError('CONFLICT', t('core.ingest.running'))
  running = true
  const dest = s.dest
  const out: IngestResultDTO = { copied: 0, skipped: 0, failed: 0, bytes: 0, backedUp: 0, cancelled: false, dest, errors: [] }
  const job = startJob('ingest', { label: t('core.ingest.preparing') })
  try {
    const files = await filesOf(s)
    let plan: PlannedCopy[]
    try {
      plan = planFor(s, files, o)
    } catch (err) {
      const msg = templateMessage(err)
      throw msg ? new RpcError('VALIDATION', msg) : err
    }
    const todo = plan.filter((p) => p.status === 'copy')
    out.skipped = plan.length - todo.length
    const total = todo.length
    const label = t('core.ingest.copying', { count: total })
    const started = Date.now()
    const progress = () => {
      const n = out.copied + out.failed
      const rate = n / Math.max(1, (Date.now() - started) / 1000)
      job.update({ label, done: n, total, failed: out.failed, rate, etaSec: rate > 0 ? Math.round((total - n) / rate) : null })
      core.emit('fileops.progress', { op: 'import', done: n, total, message: label })
    }
    progress()
    for (const p of todo) {
      try {
        await job.checkpoint()
      } catch {
        break
      }
      const parts = p.folder.split('/').filter(Boolean)
      try {
        await copyChecked(p.file.path, p.file.size, join(dest, ...parts), p.name)
        out.copied++
        out.bytes += p.file.size
        if (s.backup) {
          try {
            await copyChecked(p.file.path, p.file.size, join(s.backup, ...parts), p.name)
            out.backedUp++
          } catch (err) {
            out.errors.push({ name: p.file.rel, error: t('core.ingest.backupFailed', { error: err instanceof Error ? err.message : String(err) }) })
          }
        }
      } catch (err) {
        out.failed++
        out.errors.push({ name: p.file.rel, error: err instanceof Error ? err.message : String(err) })
        log.warn('ingest copy failed', { err: String(err) })
      }
      progress()
    }
    out.cancelled = job.cancelled
    out.errors = out.errors.slice(0, 100)
    await setSetting('ingest.lastDest', dest).catch((err: unknown) => log.warn('ingest: last destination not saved', { err: String(err) }))
    if (out.copied) await catalogDest(dest)
    return out
  } finally {
    running = false
    job.end()
    core.emit('fileops.progress', { op: 'import', done: out.copied, total: out.copied, message: 'done' })
  }
}

/** Same as Cancel in the job center: stops after the file being copied. */
export function cancelRun(): void {
  if (running) cancelJob('ingest')
}

/** Rescan the library folder holding the destination, or add the destination as a new library folder. */
async function catalogDest(dest: string): Promise<void> {
  const root = rootOf(dest)
  if (root) void scanRoot(root.id).catch((err: unknown) => log.error('scan failed', err))
  else await addRootAt(dest)
}
