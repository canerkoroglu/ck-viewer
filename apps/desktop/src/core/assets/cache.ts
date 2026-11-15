import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { rename, rm, stat, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { core } from '../ctx'
import type { PhotoLocator } from '../photos'
import { setting } from '../settings'
import { log } from '../../node/log'

// Disk caches with an LRU byte budget: full-resolution decodes (ck://full) and playback proxies (ck://media|live).

const GB = 1024 ** 3

interface Entry {
  size: number
  at: number
}

/** Other cached versions of the same photo (`prefix`) that `keep` replaces. */
export function staleVersions(names: Iterable<string>, keep: string, prefix: string): string[] {
  const out: string[] = []
  for (const k of names) if (k !== keep && k.startsWith(prefix)) out.push(k)
  return out
}

/** Least-recently-used names (index is oldest first) to evict so the total fits `budget`; `keep` is never evicted. */
export function evictionVictims(index: ReadonlyMap<string, Pick<Entry, 'size'>>, budget: number, keep: string): string[] {
  let total = 0
  for (const e of index.values()) total += e.size
  const out: string[] = []
  for (const [k, e] of index) {
    if (total <= budget) break
    if (k === keep) continue
    total -= e.size
    out.push(k)
  }
  return out
}

/** Flat directory of derived files; the index is rebuilt from disk on first use, so restarts keep the cache. */
class DiskLru {
  private index: Map<string, Entry> | null = null
  constructor(
    private readonly sub: string,
    private readonly budget: () => number
  ) {}
  get dir(): string {
    return join(core.env.cacheDir, this.sub)
  }
  private load(): Map<string, Entry> {
    if (this.index) return this.index
    mkdirSync(this.dir, { recursive: true })
    const idx = new Map<string, Entry>()
    for (const name of readdirSync(this.dir)) {
      if (name.includes('.part')) {
        // Leftover partial write from a crash; `force` ignores ENOENT, anything else is worth a warning
        // (and must not become an unhandled rejection, which would restart Core).
        void rm(join(this.dir, name), { force: true }).catch((err: unknown) => log.warn('cache .part cleanup failed', { name, err: String(err) }))
        continue
      }
      try {
        const s = statSync(join(this.dir, name))
        idx.set(name, { size: s.size, at: s.mtimeMs })
      } catch {
        // Raced with eviction: the file is gone, so it simply isn't indexed.
      }
    }
    this.index = new Map([...idx].sort((a, b) => a[1].at - b[1].at))
    return this.index
  }
  /** Path if cached (and marks it recently used). */
  hit(name: string): string | null {
    const idx = this.load()
    const e = idx.get(name)
    const p = join(this.dir, name)
    if (!e) return null
    if (!existsSync(p)) {
      idx.delete(name)
      return null
    }
    idx.delete(name)
    e.at = Date.now()
    idx.set(name, e)
    // The mtime only carries the LRU order across restarts; a file evicted meanwhile is fine.
    void utimes(p, new Date(), new Date()).catch(() => undefined)
    return p
  }
  tmp(name: string): string {
    this.load()
    return join(this.dir, name.replace(/(\.[a-z0-9]+)$/, '.part$1'))
  }
  /** Moves a finished temp file in, drops older versions for the same photo (`prefix`), then evicts to budget. */
  async commit(tmp: string, name: string, prefix: string): Promise<string> {
    const idx = this.load()
    const p = join(this.dir, name)
    await rename(tmp, p)
    for (const k of staleVersions(idx.keys(), name, prefix)) await this.drop(k)
    idx.delete(name)
    idx.set(name, { size: (await stat(p)).size, at: Date.now() })
    for (const k of evictionVictims(idx, this.budget(), name)) await this.drop(k)
    return p
  }
  private async drop(name: string): Promise<void> {
    this.index?.delete(name)
    await unlink(join(this.dir, name)).catch((err: NodeJS.ErrnoException) => {
      // ENOENT: already removed (concurrent eviction). Anything else leaves an orphan the next index rebuild re-adds.
      if (err.code !== 'ENOENT') log.warn('cache eviction failed', { dir: this.sub, name, err: String(err) })
    })
  }
}

export const fullCache = new DiskLru('full', () => setting('media.fullCacheGB') * GB)
export const proxyCache = new DiskLru('proxy', () => setting('media.proxyCacheGB') * GB)

/** Cache key part that changes when the original's content changes. */
export const contentTag = (l: PhotoLocator) => `${l.size.toString(36)}-${l.quickHash ? l.quickHash.subarray(0, 6).toString('hex') : 'x'}`
