import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { core } from './ctx'
import { log } from '../node/log'
import { planFolder, shouldWalk, type Fingerprinted, type FoundFile, type Motion, type ScanStats } from './scan/plan'
import { fingerprint, listFolder, mapLimit, statFiles } from './scan/walk'
import { pairLiveMotion } from './scan/live'
import { linkMotion, linkSidecars, registerNew } from './scan/register'
import { reconcile } from './scan/reconcile'
import { currentFilter } from './scan/patterns'
import {
  existingFiles,
  folderIdAt,
  hasContentTwin,
  knownFolderPaths,
  markFileSeen,
  refreshPhotoCounts,
  scanRootRow,
  setRootStatus,
  upsertFolder,
  type ScanRootRow
} from './scan/queries'

/**
 * Library scanner (SYSTEM_ARCHITECTURE §7): BFS walk, unchanged-file skip by (size, mtime),
 * xxh3-128 quick fingerprint, move detection by (size, quick_hash), embedded EXIF thumbnail fast path.
 * Pure planning: scan/plan.ts; fs: scan/walk.ts; catalog: scan/{queries,register,reconcile,live}.ts.
 */

const scanning = new Map<number, Promise<ScanStats>>()

/**
 * Scan a root (or only the given relative folders). Newly discovered sub-folders are always walked.
 * A full-scan request while one is running coalesces into it; folder requests queue behind it. The queued scan
 * becomes the root's entry in `scanning`, so `isScanning`/`scanSettled` cover it too.
 */
export function scanRoot(rootId: number, opts: { folders?: string[] } = {}): Promise<ScanStats> {
  const running = scanning.get(rootId)
  if (running && !opts.folders) return running
  const p: Promise<ScanStats> = (running ? running.catch(() => undefined).then(() => doScan(rootId, opts)) : doScan(rootId, opts)).finally(() => {
    if (scanning.get(rootId) === p) scanning.delete(rootId)
  })
  scanning.set(rootId, p)
  return p
}

/** Whether any scan (or one of `rootId`) is running or queued. */
export function isScanning(rootId?: number): boolean {
  return rootId === undefined ? scanning.size > 0 : scanning.has(rootId)
}

/** Resolves once no scan of the root is running (waits out scans queued behind the current one too). */
export async function scanSettled(rootId: number): Promise<void> {
  for (let p = scanning.get(rootId); p; p = scanning.get(rootId)) await p.catch(() => undefined)
}

/** Set while a file operation moves files between folders (LIB-09): new scans wait for it at their start. */
let hold: PromiseWithResolvers<void> | null = null

/**
 * Hold scans until the returned release runs. Moves update the catalog chunk by chunk with awaits in between; a scan
 * walking a folder meanwhile could see a moved file before its row follows and register it as new. Scans requested
 * during the hold (watcher events of the moves) run after it and find every file where the catalog says it is.
 * Callers wait for running scans to settle first (`isScanning`).
 */
export function holdScans(): () => void {
  const h = (hold ??= Promise.withResolvers<void>())
  return () => {
    if (hold !== h) return
    hold = null
    h.resolve()
  }
}

let invalidateTimer: ReturnType<typeof setTimeout> | null = null
function invalidateSoon(): void {
  if (invalidateTimer) return
  invalidateTimer = setTimeout(() => {
    invalidateTimer = null
    core.emit('query.invalidated', { reason: 'scan' })
    core.emit('library.changed', {})
  }, 1200)
}

/** Mutable state of one scan run, accumulated across folders. */
interface ScanRun {
  rootId: number
  scanId: number
  /** The root never finished a scan (new, or just absorbed a nested root's folders): register new files right away. */
  firstScan: boolean
  stats: ScanStats
  /** New files held back until the missing sweep (move detection); registered immediately on a first scan. */
  deferred: Fingerprinted[]
  sidecars: FoundFile[]
  motions: Motion[]
  newIds: number[]
  changedIds: number[]
}

/** Mark the root online when its directory is reachable; otherwise offline (unplugged volume, moved folder). */
async function rootReachable(root: ScanRootRow): Promise<boolean> {
  try {
    const st = await stat(root.current_path)
    if (!st.isDirectory()) throw new Error('not a directory')
    if (root.status !== 'online') setRootStatus(root.id, 'online')
    return true
  } catch {
    // Expected for disconnected volumes: the root shows as offline until the next scan finds it.
    setRootStatus(root.id, 'offline')
    core.emit('library.changed', {})
    return false
  }
}

async function doScan(rootId: number, opts: { folders?: string[] }): Promise<ScanStats> {
  await hold?.promise
  const root = scanRootRow(rootId)
  if (!root || root.status === 'removed') throw new Error('root not found')
  const stats: ScanStats = { added: 0, updated: 0, moved: 0, missing: 0, folders: 0 }
  if (!(await rootReachable(root))) return stats

  const run: ScanRun = {
    rootId,
    scanId: Date.now(),
    firstScan: root.last_scan_at === null,
    stats,
    deferred: [],
    sidecars: [],
    motions: [],
    newIds: [],
    changedIds: []
  }
  const known = knownFolderPaths(rootId)
  const partial = !!opts.folders?.length
  const filter = currentFilter()
  const queue: { rel: string; parentId: number | null }[] = []
  for (const rel of opts.folders ?? ['']) {
    // Requested folders inside an excluded tree (watcher hints, open-file) are not catalogued.
    const segs = rel ? rel.split('/') : []
    if (segs.some((_, i) => !filter.walkDir(segs.slice(0, i + 1).join('/')))) continue
    const parentId = rel ? folderIdAt(rootId, segs.slice(0, -1).join('/')) : undefined
    queue.push({ rel, parentId: parentId ?? null })
  }
  const visited: string[] = []

  while (queue.length) {
    const { rel, parentId } = queue.shift()!
    const abs = rel ? join(root.current_path, rel) : root.current_path
    let dirStat
    try {
      dirStat = await stat(abs)
    } catch {
      continue // vanished: handled by missing sweep for visited parent
    }
    const folderId = upsertFolder(rootId, rel, parentId, dirStat.mtimeMs)
    visited.push(rel)
    stats.folders++
    let listing
    try {
      listing = await listFolder(abs, rel, filter)
    } catch (err) {
      log.warn('opendir failed', { rel, err: String(err) })
      continue
    }
    for (const s of listing.subdirs) {
      const childRel = rel ? `${rel}/${s}` : s
      if (shouldWalk(childRel, partial, known, opts.folders)) queue.push({ rel: childRel, parentId: folderId })
    }
    if (listing.files.length) await scanFiles(run, abs, rel, folderId, listing.files)
  }

  const swept = await reconcile({ rootId, scanId: run.scanId, visited, partial, deferred: run.deferred })
  run.newIds.push(...swept.newIds)
  stats.added += swept.newIds.length
  stats.moved += swept.moved
  stats.missing += swept.missing

  linkSidecars(run.sidecars, run.scanId)
  const removedVideos = linkMotion(run.motions, run.scanId, swept.visitedIds)
  if (removedVideos.length) await core.hooks.emit('photos.removed', { ids: removedVideos })
  refreshPhotoCounts(rootId)
  // Files relinked from (or found gone in) other roots changed those roots' folder counts too.
  for (const other of swept.otherRoots) refreshPhotoCounts(other)
  core.sql.q('UPDATE roots SET last_scan_at = ? WHERE id = ?').run(swept.sweptAt, rootId)

  if (run.newIds.length) await core.hooks.emit('photos.added', { ids: run.newIds })
  if (run.changedIds.length) await core.hooks.emit('photos.added', { ids: run.changedIds })
  core.emit('query.invalidated', { reason: 'scan' })
  core.emit('library.changed', {})
  log.info('scan finished', { rootId, ...stats })
  return stats
}

/** Diff one folder's media/sidecar files against the catalog: skip unchanged, refresh changed, fingerprint new. */
async function scanFiles(run: ScanRun, abs: string, rel: string, folderId: number, names: string[]): Promise<void> {
  const { scanId, stats } = run
  const existing = existingFiles(folderId)
  const found = await statFiles(abs, folderId, rel, names)

  const paired = await pairLiveMotion(found, existing, abs)
  for (const m of paired) run.motions.push(m)
  // Keep already-catalogued motion rows out of the missing sweep (linkMotion finalises them after registration).
  for (const m of paired) {
    const ex = existing.get(m.file.name)
    if (ex) markFileSeen(scanId, ex.id)
  }

  const plan = planFolder(found, existing, new Set(paired.map((m) => m.file.name)))
  for (const s of plan.sidecars) run.sidecars.push(s)
  if (plan.unchanged.length) {
    const q = core.sql.q(`UPDATE files SET seen_scan_id = ?, status = 'present', missing_since = NULL WHERE id = ?`)
    core.sql.tx(() => {
      for (const id of plan.unchanged) q.run(scanId, id)
    })
  }
  // Changed content: refresh fingerprint, keep user data, re-run derived tasks.
  for (const { file, ex } of plan.changed) {
    try {
      const fp = await fingerprint(join(abs, file.name), file.size, false, false)
      core.sql
        .q(
          `UPDATE files SET size = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, quick_hash = ?, content_hash = NULL, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`
        )
        .run(file.size, file.mtimeMs, file.ctimeMs, file.inode, fp.quickHash, scanId, ex.id)
      if (ex.photo_id) {
        core.sql.q('UPDATE photos SET thumb_rev = 0, updated_at = ? WHERE id = ?').run(Date.now(), ex.photo_id)
        run.changedIds.push(ex.photo_id)
      }
      stats.updated++
    } catch (err) {
      log.warn('fingerprint failed', { name: file.name, err: String(err) })
    }
  }
  const fps = await mapLimit(plan.toFingerprint, 8, async (f): Promise<Fingerprinted | null> => {
    try {
      return { ...f, ...(await fingerprint(join(abs, f.name), f.size, true, f.mt === 'raw')) }
    } catch (err) {
      // Unreadable or vanished since lstat: skipped this scan, picked up again by the next one.
      log.warn('fingerprint failed', { name: f.name, err: String(err) })
      return null
    }
  })
  const ready = fps.filter((x): x is Fingerprinted => !!x)
  if (run.firstScan) {
    // A first scan registers right away for a fast first grid; only files whose content is already catalogued
    // (moved in from another root or onto a missing file) wait for move detection in the sweep.
    const fresh: Fingerprinted[] = []
    for (const f of ready) (hasContentTwin(f.size, f.quickHash) ? run.deferred : fresh).push(f)
    const ids = await registerNew(fresh, scanId)
    run.newIds.push(...ids)
    stats.added += ids.length
    invalidateSoon()
  } else run.deferred.push(...ready)
}
