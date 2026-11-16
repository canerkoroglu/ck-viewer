import watcher from '@parcel/watcher'
import type { AsyncSubscription } from '@parcel/watcher'
import { stat } from 'node:fs/promises'
import { relative, sep, dirname } from 'node:path'
import { extOf, mediaTypeOf } from '@shared/formats'
import { core } from './ctx'
import { scanRoot } from './scanner'
import { currentFilter, watcherIgnoreGlobs } from './scan/patterns'
import { setRootStatus } from './scan/queries'
import { setting } from './settings'
import { log } from '../node/log'

/**
 * Root watchers (ADR-012): events are invalidation hints coalesced into folder rescans (1.5 s debounce).
 * A 30 s root check (LIB-04/LIB-06) notices volumes that went away or came back (offline → online: rescan and
 * re-subscribe) and rescans roots that can't be watched (network shares, failed or broken subscriptions)
 * every few minutes instead.
 */

const subs = new Map<number, AsyncSubscription>()
const pending = new Map<number, Set<string>>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()
/** Last fallback rescan per unwatched root. */
const lastPoll = new Map<number, number>()

const CHECK_MS = 30_000
const POLL_MS = 5 * 60_000
/** A hung network mount must not stall the check loop. */
const REACH_TIMEOUT_MS = 5_000

let checkTimer: ReturnType<typeof setInterval> | undefined
let checking = false

/** UNC paths are network shares; macOS SMB mounts under /Volumes are watched (FSEvents degrades gracefully). */
function isNetworkPath(p: string): boolean {
  return p.startsWith('//') || p.startsWith('\\\\')
}

/** Whether an event path (relative to the root) can change the catalog under the current include/exclude patterns. */
function relevant(rel: string): boolean {
  const parts = rel.split(sep)
  const filter = currentFilter()
  const name = parts[parts.length - 1]
  const ext = extOf(name)
  const isFile = !!ext
  const dirs = isFile ? parts.slice(0, -1) : parts
  if (dirs.some((_, i) => !filter.walkDir(dirs.slice(0, i + 1).join('/')))) return false
  if (!isFile) return true
  return (ext === 'xmp' || !!mediaTypeOf(ext)) && filter.takeFile(parts.join('/'), ext === 'xmp')
}

export async function watchRoot(rootId: number, path: string): Promise<void> {
  await unwatchRoot(rootId)
  if (isNetworkPath(path)) return
  try {
    const sub = await watcher.subscribe(
      path,
      (err, events) => {
        if (err) {
          // Broken subscription (volume unmounted, FSEvents overflow): the root check takes over and re-subscribes.
          log.warn('watcher error; falling back to periodic rescan', { rootId, err: String(err) })
          void unwatchRoot(rootId)
          return
        }
        let set = pending.get(rootId)
        if (!set) pending.set(rootId, (set = new Set()))
        for (const e of events) {
          const rel = relative(path, e.path)
          if (!rel || rel.startsWith('..') || !relevant(rel)) continue
          // A created/deleted directory: rescan its parent (new dirs are walked recursively).
          const folder = extOf(rel) ? dirname(rel) : e.type === 'update' ? rel : dirname(rel)
          set.add(folder === '.' ? '' : folder.split(sep).join('/'))
        }
        if (!set.size) return
        clearTimeout(timers.get(rootId))
        timers.set(
          rootId,
          setTimeout(() => {
            const folders = [...(pending.get(rootId) ?? [])]
            pending.delete(rootId)
            void scanRoot(rootId, { folders }).catch((e2) => log.warn('watch rescan failed', String(e2)))
          }, 1500)
        )
      },
      { ignore: watcherIgnoreGlobs(setting('library.exclude')) }
    )
    subs.set(rootId, sub)
  } catch (err) {
    log.warn('watch failed; falling back to periodic rescan', { rootId, err: String(err) })
  }
}

export async function unwatchRoot(rootId: number): Promise<void> {
  const s = subs.get(rootId)
  subs.delete(rootId)
  clearTimeout(timers.get(rootId))
  if (s) await s.unsubscribe().catch((err) => log.warn('unwatch failed', { rootId, err: String(err) }))
}

async function reachable(path: string): Promise<boolean> {
  const timeout = Promise.withResolvers<false>()
  const timer = setTimeout(() => timeout.resolve(false), REACH_TIMEOUT_MS)
  // Unreachable (unplugged volume, dropped share): reported as offline.
  const probe = stat(path).then(
    (s) => s.isDirectory(),
    () => false
  )
  try {
    return await Promise.race([probe, timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

interface CheckRootRow {
  id: number
  current_path: string
  status: 'online' | 'offline'
  watch: number
}

/** One pass of the root check: offline/online transitions, then fallback rescans of unwatched roots. */
export async function checkRoots(now = Date.now()): Promise<void> {
  if (checking) return
  checking = true
  try {
    const roots = core.sql.all<CheckRootRow>(`SELECT id, current_path, status, watch FROM roots WHERE status IN ('online', 'offline')`)
    for (const r of roots) {
      const ok = await reachable(r.current_path)
      if (!ok) {
        if (r.status === 'online') {
          log.info('library folder went offline', { rootId: r.id })
          await unwatchRoot(r.id)
          setRootStatus(r.id, 'offline')
          core.emit('library.changed', {})
        }
        continue
      }
      if (r.status === 'offline') {
        log.info('library folder is back online', { rootId: r.id })
        lastPoll.set(r.id, now)
        await scanRoot(r.id).catch((err) => log.warn('rescan of returning folder failed', String(err)))
        if (r.watch) await watchRoot(r.id, r.current_path)
        continue
      }
      if (!r.watch || subs.has(r.id)) continue
      // Watching wanted but impossible or broken: retry the subscription, rescan every POLL_MS meanwhile.
      if (!isNetworkPath(r.current_path)) await watchRoot(r.id, r.current_path)
      if (now - (lastPoll.get(r.id) ?? 0) < POLL_MS) continue
      lastPoll.set(r.id, now)
      await scanRoot(r.id).catch((err) => log.warn('periodic rescan failed', String(err)))
    }
  } finally {
    checking = false
  }
}

export async function startWatchers(): Promise<void> {
  const roots = core.sql.all<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE status = 'online' AND watch = 1`)
  // The startup reconciliation scan covers every root; the first fallback rescan is due POLL_MS later.
  const now = Date.now()
  for (const r of roots) {
    lastPoll.set(r.id, now)
    await watchRoot(r.id, r.current_path)
  }
  if (!checkTimer) {
    checkTimer = setInterval(() => void checkRoots().catch((err) => log.warn('root check failed', String(err))), CHECK_MS)
    checkTimer.unref?.()
  }
}

export async function stopWatchers(): Promise<void> {
  clearInterval(checkTimer)
  checkTimer = undefined
  // unwatchRoot deletes the current key synchronously, which Map iteration tolerates.
  for (const id of subs.keys()) await unwatchRoot(id)
}
