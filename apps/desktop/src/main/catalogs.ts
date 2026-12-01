import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'

/**
 * Catalogs (no Electron imports; unit-tested in tests/catalogs.test.ts). A catalog is a folder holding the catalog
 * database, the vector database, its backups and (by default) its thumbnail/preview caches, so it can live anywhere,
 * e.g. on an external drive next to the photos:
 *
 *   <Name>.ckcatalog/
 *     catalog.json        manifest (id, name, where the caches live)
 *     catalog.sqlite      + -wal/-shm, restore markers           (catalogDir)
 *     vectors.sqlite      face/image embeddings
 *     catalog.lock        exclusive lock (catalog-lock.ts)
 *     backups/            VACUUM INTO snapshots
 *     cache/              thumbs.sqlite, previews/, full/, proxy/ (when caches are kept inside)
 *
 * The default catalog is the original layout in userData (`catalog/`, `backups/`, cache folder from boot prefs) and
 * needs no migration. Machine-scoped `catalogs.json` in userData remembers the recent catalogs and the last one open.
 * Models, logs, map tiles, keys and device prefs stay machine-scoped in userData.
 */

export const DEFAULT_KEY = 'default'
export const CATALOG_EXT = '.ckcatalog'
export const MANIFEST_FILE = 'catalog.json'
export const CONFIG_FILE = 'catalogs.json'
export const CATALOG_DB = 'catalog.sqlite'
export const RECENT_MAX = 10

const ManifestSchema = z.object({
  format: z.literal(1),
  id: z.string().min(8).max(64),
  name: z.string().min(1).max(200),
  createdAt: z.number(),
  /** 'inside': caches in `<catalog>/cache` (portable); 'local': in this Mac's userData (smaller catalog folder). */
  caches: z.enum(['inside', 'local']).default('inside')
})
export type CatalogManifest = z.output<typeof ManifestSchema>

const RecentSchema = z.object({ path: z.string().min(1), id: z.string(), name: z.string(), openedAt: z.number() })
export type RecentCatalog = z.output<typeof RecentSchema>

const ConfigSchema = z.object({
  /** Folder of the catalog to open at launch; null = the default catalog. */
  last: z.string().min(1).nullable().default(null),
  recent: z.array(RecentSchema).default([]),
  /** One-shot: the user chose "Open Anyway" for a catalog locked on another Mac (consumed at the next launch). */
  forceLock: z.string().nullable().default(null)
})
export type CatalogsConfig = z.output<typeof ConfigSchema>

export function readCatalogsConfig(userData: string): CatalogsConfig {
  const file = join(userData, CONFIG_FILE)
  if (existsSync(file)) {
    try {
      const r = ConfigSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
      if (r.success) return r.data
    } catch {
      // Torn/corrupt file: start over with the default catalog (the catalogs themselves are untouched).
    }
  }
  return ConfigSchema.parse({})
}

/** Atomic write (temp file + rename). */
export function writeCatalogsConfig(userData: string, cfg: CatalogsConfig): CatalogsConfig {
  const next = ConfigSchema.parse(cfg)
  mkdirSync(userData, { recursive: true })
  const file = join(userData, CONFIG_FILE)
  writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2))
  renameSync(`${file}.tmp`, file)
  return next
}

/** Moves a catalog to the top of the recent list (deduplicated by folder, capped at RECENT_MAX). */
export function rememberCatalog(cfg: CatalogsConfig, entry: Omit<RecentCatalog, 'openedAt'>, now = Date.now()): CatalogsConfig {
  const path = resolve(entry.path)
  const recent = [{ ...entry, path, openedAt: now }, ...cfg.recent.filter((r) => resolve(r.path) !== path)].slice(0, RECENT_MAX)
  return { ...cfg, recent }
}

export function forgetCatalog(cfg: CatalogsConfig, path: string): CatalogsConfig {
  const p = resolve(path)
  return { ...cfg, recent: cfg.recent.filter((r) => resolve(r.path) !== p), last: cfg.last && resolve(cfg.last) === p ? null : cfg.last }
}

/** Opaque key for a catalog in renderer ↔ main messages (paths don't cross as capabilities). */
export const catalogKey = (folder: string | null): string =>
  folder === null ? DEFAULT_KEY : createHash('sha256').update(resolve(folder)).digest('hex').slice(0, 16)

/** Where everything of one catalog lives (handed to Core/AI/Media as environment variables). */
export interface CatalogPaths {
  key: string
  isDefault: boolean
  /** Manifest id (null for the default catalog). */
  id: string | null
  /** Display name ('' for the default catalog: the UI shows its localized name). */
  name: string
  /** The catalog folder (default catalog: userData). */
  folder: string
  /** catalog.sqlite, vectors.sqlite, restore markers, lock. */
  catalogDir: string
  backupDir: string
  cacheDir: string
  cachesInside: boolean
}

export function defaultCatalogPaths(userData: string, cacheDir: string): CatalogPaths {
  return {
    key: DEFAULT_KEY,
    isDefault: true,
    id: null,
    name: '',
    folder: userData,
    catalogDir: join(userData, 'catalog'),
    backupDir: join(userData, 'backups'),
    cacheDir,
    cachesInside: false
  }
}

/** Caches of a catalog that keeps them on this Mac rather than in its folder. */
export const localCacheDir = (userData: string, id: string) => join(userData, 'catalog-caches', id)

export function customCatalogPaths(folder: string, manifest: CatalogManifest, userData: string): CatalogPaths {
  const dir = resolve(folder)
  const inside = manifest.caches === 'inside'
  return {
    key: catalogKey(dir),
    isDefault: false,
    id: manifest.id,
    name: manifest.name,
    folder: dir,
    catalogDir: dir,
    backupDir: join(dir, 'backups'),
    cacheDir: inside ? join(dir, 'cache') : localCacheDir(userData, manifest.id),
    cachesInside: inside
  }
}

/** Name a new catalog folder gets from what the user typed (`Travel` → `Travel.ckcatalog`). */
export function catalogFolderFor(chosen: string): string {
  const p = resolve(chosen)
  return p.toLowerCase().endsWith(CATALOG_EXT) ? p : p + CATALOG_EXT
}

export const nameFromFolder = (folder: string): string => {
  const b = basename(resolve(folder))
  return (b.toLowerCase().endsWith(CATALOG_EXT) ? b.slice(0, -CATALOG_EXT.length) : b) || b
}

export function readManifest(folder: string): CatalogManifest | null {
  try {
    const r = ManifestSchema.safeParse(JSON.parse(readFileSync(join(folder, MANIFEST_FILE), 'utf8')))
    return r.success ? r.data : null
  } catch {
    return null
  }
}

function writeManifest(folder: string, m: CatalogManifest): void {
  const file = join(folder, MANIFEST_FILE)
  writeFileSync(`${file}.tmp`, JSON.stringify(m, null, 2))
  renameSync(`${file}.tmp`, file)
}

/** Creates an empty catalog folder (the database is created and migrated by Core on first open). */
export function createCatalogFolder(folder: string, opts: { name?: string; cachesInside?: boolean } = {}): CatalogManifest {
  const dir = resolve(folder)
  if (existsSync(dir)) {
    const s = statSync(dir)
    if (!s.isDirectory()) throw new CatalogError('exists')
    if (readdirSync(dir).some((n) => !n.startsWith('.'))) throw new CatalogError('exists')
  }
  mkdirSync(dir, { recursive: true })
  const manifest: CatalogManifest = {
    format: 1,
    id: randomUUID(),
    name: opts.name?.trim() || nameFromFolder(dir),
    createdAt: Date.now(),
    caches: opts.cachesInside === false ? 'local' : 'inside'
  }
  writeManifest(dir, manifest)
  return manifest
}

export type CatalogProblem =
  /** The folder isn't there (drive not connected, moved or deleted). */
  | 'missing'
  /** Neither a manifest nor a catalog database. */
  | 'not-catalog'
  /** Written by a newer CK Viewer (schema version above this build's latest migration). */
  | 'newer'
  /** The database can't be read (damaged, or not a CK Viewer catalog). */
  | 'unreadable'
  /** It's the default catalog's own folder (open the default catalog instead). */
  | 'default-folder'
  | 'exists'
  | 'network'

export class CatalogError extends Error {
  constructor(
    public problem: CatalogProblem,
    public detail?: string
  ) {
    super(detail ? `${problem}: ${detail}` : problem)
  }
}

/** Schema version of a catalog database (0 for an empty file); throws CatalogError for non-catalogs. */
export function catalogSchemaVersion(file: string): number {
  let db: Database.Database
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
  } catch (err) {
    throw new CatalogError('unreadable', err instanceof Error ? err.message : String(err))
  }
  try {
    const v = Number(db.pragma('user_version', { simple: true }))
    if (v > 0) {
      const n = db.prepare<[], number>(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('photos', 'processing_state')`).pluck().get() ?? 0
      if (n < 2) throw new CatalogError('not-catalog')
    }
    return v
  } catch (err) {
    if (err instanceof CatalogError) throw err
    throw new CatalogError('unreadable', err instanceof Error ? err.message : String(err))
  } finally {
    db.close()
  }
}

export interface InspectedCatalog {
  folder: string
  manifest: CatalogManifest
  /** Schema version of the existing database; null for a new (still empty) catalog. */
  schemaVersion: number | null
  /** A folder with a catalog database but no manifest got one (e.g. a copied `catalog` folder). */
  adopted: boolean
}

/**
 * Checks a catalog folder before it is opened: present, a catalog, not written by a newer app. Folders holding a
 * catalog database without a manifest are adopted (a manifest is written) unless `readOnly`.
 */
export function inspectCatalogFolder(folder: string, latestSchema: number, opts: { defaultCatalogDir?: string; readOnly?: boolean } = {}): InspectedCatalog {
  const dir = resolve(folder)
  if (opts.defaultCatalogDir && (resolve(opts.defaultCatalogDir) === dir || resolve(dirname(opts.defaultCatalogDir)) === dir))
    throw new CatalogError('default-folder')
  let s
  try {
    s = statSync(dir)
  } catch {
    throw new CatalogError('missing')
  }
  if (!s.isDirectory()) throw new CatalogError('not-catalog')
  const db = join(dir, CATALOG_DB)
  const hasDb = existsSync(db)
  let manifest = readManifest(dir)
  if (!manifest && !hasDb) throw new CatalogError('not-catalog')
  const schemaVersion = hasDb ? catalogSchemaVersion(db) : null
  if (schemaVersion !== null && schemaVersion > latestSchema) throw new CatalogError('newer', `${schemaVersion} > ${latestSchema}`)
  let adopted = false
  if (!manifest) {
    manifest = { format: 1, id: randomUUID(), name: nameFromFolder(dir), createdAt: Date.now(), caches: 'inside' }
    if (!opts.readOnly) writeManifest(dir, manifest)
    adopted = true
  }
  return { folder: dir, manifest, schemaVersion, adopted }
}

/** Schema check of the default catalog (missing database = fresh install). Throws CatalogError('newer'). */
export function checkDefaultCatalog(catalogDir: string, latestSchema: number): number | null {
  const db = join(catalogDir, CATALOG_DB)
  if (!existsSync(db)) return null
  const v = catalogSchemaVersion(db)
  if (v > latestSchema) throw new CatalogError('newer', `${v} > ${latestSchema}`)
  return v
}
