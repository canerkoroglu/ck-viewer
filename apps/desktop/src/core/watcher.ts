import watcher from '@parcel/watcher'
import type { AsyncSubscription } from '@parcel/watcher'
import { relative, sep, dirname } from 'node:path'
import { extOf, isExcludedDir, mediaTypeOf } from '@shared/formats'
import { core } from './ctx'
import { scanRoot } from './scanner'
import { log } from '../node/log'

/**
 * Root watchers (ADR-012): events are invalidation hints coalesced into folder rescans (1.5 s debounce).
 * Network volumes are not watched (periodic rescan instead).
 */

const subs = new Map<number, AsyncSubscription>()
const pending = new Map<number, Set<string>>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()

/** UNC paths are network shares; macOS SMB mounts under /Volumes are watched (FSEvents degrades gracefully). */
function isNetworkPath(p: string): boolean {
  return p.startsWith('//') || p.startsWith('\\\\')
}

function relevant(rel: string): boolean {
  const parts = rel.split(sep)
  if (parts.slice(0, -1).some((d) => isExcludedDir(d))) return false
  const name = parts[parts.length - 1]
  if (name.startsWith('.')) return false
  const ext = extOf(name)
  return !ext || ext === 'xmp' || !!mediaTypeOf(ext)
}

export async function watchRoot(rootId: number, path: string): Promise<void> {
  await unwatchRoot(rootId)
  if (isNetworkPath(path)) return
  try {
    const sub = await watcher.subscribe(
      path,
      (err, events) => {
        if (err) {
          log.warn('watcher error', { rootId, err: String(err) })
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
      { ignore: ['**/.*', '**/@eaDir/**', '**/*.lrdata/**', '**/node_modules/**'] }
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

export async function startWatchers(): Promise<void> {
  const roots = core.sql.all<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE status = 'online' AND watch = 1`)
  for (const r of roots) await watchRoot(r.id, r.current_path)
}

export async function stopWatchers(): Promise<void> {
  // unwatchRoot deletes the current key synchronously, which Map iteration tolerates.
  for (const id of subs.keys()) await unwatchRoot(id)
}
