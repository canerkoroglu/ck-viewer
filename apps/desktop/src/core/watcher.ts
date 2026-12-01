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
import { tryResolveMoved } from './roots'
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
/** Per-root request counter: a subscription that resolves after a newer watch/unwatch request is dropped. */
const gens = new Map<number, number>()
/** Roots with a subscription in flight (→ its request generation). */
const subscribing = new Map<number, number>()
/** Roots being added, merged, relocated or removed (hold count): the root check leaves them alone. */
const busy = new Map<number, number>()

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

function nextGen(rootId: number): number {
  const gen = (gens.get(rootId) ?? 0) + 1
  gens.set(rootId, gen)
  return gen
}

/**
 * Keep the root check away from `ids` until the returned release runs (library.addRoot/removeRoot/relocateRoot:
 * it must not re-subscribe, rescan or mark offline a root whose row is about to change).
 */
export function holdRoots(ids: number[]): () => void {
  for (const id of ids) busy.set(id, (busy.get(id) ?? 0) + 1)
  return () => {
    for (const id of ids) {
      const n = (busy.get(id) ?? 1) - 1
      if (n) busy.set(id, n)
      else busy.delete(id)
    }
  }
}

/** Subscribe to the root (replacing any subscription). Safe to call concurrently: the latest request wins. */
export async function watchRoot(rootId: number, path: string): Promise<void> {
  const gen = nextGen(rootId)
  const network = isNetworkPath(path)
  // Registered synchronously, so the root check sees the request at once and doesn't start a second one.
  if (!network) subscribing.set(rootId, gen)
  try {
    await detach(rootId)
    if (network || gens.get(rootId) !== gen) return
    const sub = await watcher.subscribe(
      path,
      (err, events) => {
        // A superseded subscription (unsubscribe still settling) must not tear down or feed its replacement.
        if (gens.get(rootId) !== gen) return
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
    const wanted = core.sql.val(`SELECT 1 FROM roots WHERE id = ? AND status = 'online' AND watch = 1 AND current_path = ?`, rootId, path)
    // Superseded by a newer watch/unwatch, or the root was removed, moved or switched to unwatched meanwhile.
    if (gens.get(rootId) !== gen || !wanted) await sub.unsubscribe().catch((err) => log.warn('unwatch failed', { rootId, err: String(err) }))
    else subs.set(rootId, sub)
  } catch (err) {
    log.warn('watch failed; falling back to periodic rescan', { rootId, err: String(err) })
  } finally {
    if (subscribing.get(rootId) === gen) subscribing.delete(rootId)
  }
}

export async function unwatchRoot(rootId: number): Promise<void> {
  nextGen(rootId)
  await detach(rootId)
}

async function detach(rootId: number): Promise<void> {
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

/** The root's row for the check, unless it is held by a library operation or no longer online/offline. */
function checkRow(id: number): CheckRootRow | undefined {
  if (busy.has(id)) return undefined
  return core.sql.get<CheckRootRow>(`SELECT id, current_path, status, watch FROM roots WHERE id = ? AND status IN ('online', 'offline')`, id)
}

/** One pass of the root check: offline/online transitions, then fallback rescans of unwatched roots. */
export async function checkRoots(now = Date.now()): Promise<void> {
  if (checking) return
  checking = true
  try {
    // Rows are re-read after every await: a root may be relocated, merged into a new parent or removed meanwhile.
    for (const id of core.sql.col<number>(`SELECT id FROM roots WHERE status IN ('online', 'offline')`)) {
      const probed = checkRow(id)?.current_path
      if (probed === undefined) continue
      const ok = await reachable(probed)
      const r = checkRow(id)
      if (!r || r.current_path !== probed) continue
      if (!ok) {
        // Moved disk / portable catalog: the folder may be found at its disk's new mount point or next to the catalog.
        if (await tryResolveMoved(id).catch((err: unknown) => log.warn('moved-root check failed', { rootId: id, err: String(err) }))) continue
        if (r.status === 'online') {
          log.info('library folder went offline', { rootId: id })
          await unwatchRoot(id)
          setRootStatus(id, 'offline')
          core.emit('library.changed', {})
        }
        continue
      }
      if (r.status === 'offline') {
        log.info('library folder is back online', { rootId: id })
        lastPoll.set(id, now)
        await scanRoot(id).catch((err) => log.warn('rescan of returning folder failed', String(err)))
        const back = checkRow(id)
        if (back?.watch && back.current_path === probed) await watchRoot(id, probed)
        continue
      }
      if (!r.watch || subs.has(id) || subscribing.has(id)) continue
      // Watching wanted but impossible or broken: retry the subscription, rescan every POLL_MS meanwhile.
      if (!isNetworkPath(probed)) await watchRoot(id, probed)
      if (now - (lastPoll.get(id) ?? 0) < POLL_MS || checkRow(id)?.current_path !== probed) continue
      lastPoll.set(id, now)
      await scanRoot(id).catch((err) => log.warn('periodic rescan failed', String(err)))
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
