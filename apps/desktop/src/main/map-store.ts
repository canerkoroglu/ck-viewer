import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { evictionPlan, tileCacheFile, validPackId } from './gateway'
import { log } from '../node/log'

/**
 * Map tile storage (no Electron imports, unit-tested): the regular cache `<userData>/cache/tiles` (TTL, byte budget)
 * and offline area packs `<userData>/maps/packs/<id>/` (pinned: never expire, never evicted; `pack.json` manifest
 * written by Core, tiles in the same `<source>/<h2>/<sha1>` layout as the cache).
 */

const MANIFEST = 'pack.json'

const isEnoent = (err: unknown) => err instanceof Error && 'code' in err && err.code === 'ENOENT'

export class MapStore {
  private ids: string[] | null = null

  constructor(
    readonly cacheDir: string,
    readonly packsDir: string
  ) {}

  cacheFile(source: string, key: string): string {
    return tileCacheFile(this.cacheDir, source, key)
  }

  packFile(id: string, source: string, key: string): string {
    if (!validPackId(id)) throw new Error(`invalid pack id ${id}`)
    return tileCacheFile(join(this.packsDir, id), source, key)
  }

  private async packIds(): Promise<string[]> {
    if (this.ids) return this.ids
    const names = await readdir(this.packsDir).catch((err: unknown) => {
      if (!isEnoent(err)) log.warn('map packs unreadable', String(err))
      return [] as string[]
    })
    this.ids = names.filter(validPackId)
    return this.ids
  }

  /** File of a pinned copy of `source` + `key` in any pack, or null. */
  async pinned(source: string, key: string): Promise<string | null> {
    for (const id of await this.packIds()) {
      const f = this.packFile(id, source, key)
      if (await stat(f).catch(() => null)) return f // null: not in this pack
    }
    return null
  }

  /** Stores a resource in a pack (atomic; content type alongside, like the cache). */
  async writePackItem(id: string, source: string, key: string, data: Uint8Array, type: string): Promise<void> {
    const f = this.packFile(id, source, key)
    await writeAtomic(f, data, type)
    if (this.ids && !this.ids.includes(id)) this.ids.push(id)
  }

  async writeManifest(id: string, manifest: unknown): Promise<void> {
    if (!validPackId(id)) throw new Error(`invalid pack id ${id}`)
    const dir = join(this.packsDir, id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${MANIFEST}.tmp`), JSON.stringify(manifest))
    await rename(join(dir, `${MANIFEST}.tmp`), join(dir, MANIFEST))
    this.ids = null
  }

  /** Every pack manifest (unparseable ones are skipped with a warning). */
  async manifests(): Promise<unknown[]> {
    const out: unknown[] = []
    for (const id of await this.packIds()) {
      try {
        out.push(JSON.parse(await readFile(join(this.packsDir, id, MANIFEST), 'utf8')))
      } catch (err) {
        if (!isEnoent(err)) log.warn('map pack manifest unreadable', { id, err: String(err) })
      }
    }
    return out
  }

  async deletePack(id: string): Promise<void> {
    if (!validPackId(id)) throw new Error(`invalid pack id ${id}`)
    this.ids = null
    await rm(join(this.packsDir, id), { recursive: true, force: true })
  }

  /** Deletes the oldest-fetched cache entries until the cache fits `budget` bytes. Packs are untouched. */
  async evictCache(budget: number): Promise<{ removed: number; total: number }> {
    const files: { path: string; size: number; mtimeMs: number }[] = []
    for (const source of await readdir(this.cacheDir).catch(() => [] as string[])) {
      for (const h2 of await readdir(join(this.cacheDir, source)).catch(() => [] as string[])) {
        const dir = join(this.cacheDir, source, h2)
        for (const name of await readdir(dir).catch(() => [] as string[])) {
          if (name.includes('.')) continue // `.type` / `.tmp` companions go with their entry
          const s = await stat(join(dir, name)).catch(() => null) // raced with a rewrite
          if (s) files.push({ path: join(dir, name), size: s.size, mtimeMs: s.mtimeMs })
        }
      }
    }
    const victims = evictionPlan(files, budget)
    for (const p of victims) {
      for (const f of [p, `${p}.type`]) {
        await unlink(f).catch((err: unknown) => {
          if (!isEnoent(err)) log.warn('map cache eviction failed', { file: f, err: String(err) })
        })
      }
    }
    return { removed: victims.length, total: files.reduce((n, f) => n + f.size, 0) }
  }
}

/** Writes `<file>` via a temp file plus its `<file>.type`. */
export async function writeAtomic(file: string, data: Uint8Array, type: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, data)
  await rename(`${file}.tmp`, file)
  await writeFile(`${file}.type`, type)
}
