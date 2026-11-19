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
  /** Bytes and files currently cached. */
  stats(): { bytes: number; items: number } {
    let bytes = 0
    const idx = this.load()
    for (const e of idx.values()) bytes += e.size
    return { bytes, items: idx.size }
  }
  /** Evict to budget (after the cap was lowered). */
  async trim(): Promise<void> {
    for (const k of evictionVictims(this.load(), this.budget(), '')) await this.drop(k)
  }
  /** Delete every finished entry (temp files of renders in progress are left to their writers). */
  async clear(): Promise<void> {
    // Snapshot the keys: `drop` mutates the index, and entries written during the awaits must survive.
    for (const k of Array.from(this.load().keys())) await this.drop(k)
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

// Thumbnails (thumbs.sqlite) and previews (cache/previews, indexed by thumbs.sqlite `previews`): byte budgets with
// least-recently-used eviction. Evicted entries are re-rendered on demand (ck://thumb falls back to Core).

/** Evict down to this share of the budget, so a full cache isn't trimmed again on every check. */
const TRIM_TO = 0.9

export function thumbStats(): { bytes: number; items: number } {
  return core.thumbs.get<{ bytes: number; items: number }>('SELECT coalesce(sum(length(data)), 0) AS bytes, count(*) AS items FROM thumbnails')!
}

export function previewStats(): { bytes: number; items: number } {
  return core.thumbs.get<{ bytes: number; items: number }>('SELECT coalesce(sum(bytes), 0) AS bytes, count(*) AS items FROM previews')!
}

export function faceCropStats(): { bytes: number; items: number } {
  return core.thumbs.get<{ bytes: number; items: number }>('SELECT coalesce(sum(length(data)), 0) AS bytes, count(*) AS items FROM face_crops')!
}

/** `last_access` resolution: a read within this window of the row's stamp writes nothing (trims run every 10 minutes). */
const TOUCH_EVERY_MS = 10 * 60_000

/**
 * Stamp `last_access` on thumbnails that were read, given as flat [photoId, tier, …]: batches of what main's ck://thumb
 * served from its read-only handle, and Core's own `thumb()` hits. Rows stamped recently are skipped, so a grid redrawn
 * over and over costs no writes. Keeps `trimThumbs` evicting the least recently used.
 */
export function touchThumbs(seen: number[]): void {
  if (seen.length < 2) return
  const now = Date.now()
  const st = core.thumbs.q('UPDATE thumbnails SET last_access = ? WHERE photo_id = ? AND tier = ? AND last_access < ?')
  core.thumbs.tx(() => {
    for (let i = 0; i + 1 < seen.length; i += 2) st.run(now, seen[i], seen[i + 1], now - TOUCH_EVERY_MS)
  })
}

/** Oldest-accessed thumbnails out until the table fits `cache.thumbsGB` (returns bytes freed). */
export function trimThumbs(): number {
  const budget = setting('cache.thumbsGB') * GB
  const total = thumbStats().bytes
  if (total <= budget) return 0
  const excess = total - budget * TRIM_TO
  let freed = 0
  const pick = core.thumbs.q<{ photo_id: number; tier: number; n: number }>(
    'SELECT photo_id, tier, length(data) AS n FROM thumbnails ORDER BY last_access LIMIT 5000'
  )
  const del = core.thumbs.q('DELETE FROM thumbnails WHERE photo_id = ? AND tier = ?')
  while (freed < excess) {
    const rows = pick.all()
    if (!rows.length) break
    freed += core.thumbs.tx(() => {
      let batch = 0
      for (const r of rows) {
        if (freed + batch >= excess) break
        del.run(r.photo_id, r.tier)
        batch += r.n
      }
      return batch
    })
  }
  if (freed) log.info('thumbnail cache trimmed', { freed })
  return freed
}

/** Oldest-accessed previews out until they fit `cache.previewsGB` (returns bytes freed). */
export async function trimPreviews(): Promise<number> {
  const budget = setting('cache.previewsGB') * GB
  const total = previewStats().bytes
  if (total <= budget) return 0
  let excess = total - budget * TRIM_TO
  let freed = 0
  const pick = core.thumbs.q<{ photo_id: number; path: string; bytes: number }>('SELECT photo_id, path, bytes FROM previews ORDER BY last_access LIMIT 2000')
  const del = core.thumbs.q('DELETE FROM previews WHERE photo_id = ?')
  while (excess > 0) {
    const rows = pick.all()
    if (!rows.length) break
    for (const r of rows) {
      if (excess <= 0) break
      del.run(r.photo_id)
      await rm(r.path, { force: true })
      excess -= r.bytes
      freed += r.bytes
    }
  }
  if (freed) log.info('preview cache trimmed', { freed })
  return freed
}

export const previewsDir = () => join(core.env.cacheDir, 'previews')

export function clearThumbs(): void {
  core.thumbs.q('DELETE FROM thumbnails').run()
  compactThumbs()
}

export async function clearPreviews(): Promise<void> {
  core.thumbs.q('DELETE FROM previews').run()
  await rm(previewsDir(), { recursive: true, force: true })
}

export function clearFaceCrops(): void {
  core.thumbs.q('DELETE FROM face_crops').run()
  compactThumbs()
}

/** Give the freed pages back to the disk. */
function compactThumbs(): void {
  try {
    core.thumbs.db.exec('VACUUM')
    core.thumbs.db.pragma('wal_checkpoint(TRUNCATE)')
  } catch (err) {
    // Busy (a reader mid-transaction): the space is reused by new thumbnails instead.
    log.warn('thumbs.sqlite vacuum skipped', String(err))
  }
}

/** Cache key part that changes when the original's content changes. */
export const contentTag = (l: PhotoLocator) => `${l.size.toString(36)}-${l.quickHash ? l.quickHash.subarray(0, 6).toString('hex') : 'x'}`
