import Database from 'better-sqlite3'
import type { Database as DB, Statement } from 'better-sqlite3'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { t } from '@shared/i18n'
import { log } from '../node/log'
import { legacyMigrationFiles, migrationFiles } from '../node/schema'
import { applyPendingRestore } from './fileops/restore'

export interface Migration {
  version: number
  name: string
  sql: string
}

/** Migrations of migrations/legacy (the history before the init baseline). */
export const loadLegacyMigrations = (files: Record<string, string> = legacyMigrationFiles): Migration[] => loadMigrations(files)

export function loadMigrations(files: Record<string, string> = migrationFiles): Migration[] {
  return Object.entries(files)
    .map(([path, sql]) => {
      const base = path
        .split('/')
        .pop()!
        .replace(/\.sql$/, '')
      const m = /^(\d{4})_(.+)$/.exec(base)
      if (!m) throw new Error(`Bad migration file name ${base}`)
      return { version: Number(m[1]), name: m[2], sql }
    })
    .sort((a, b) => a.version - b.version)
}

export function applyPragmas(db: DB): void {
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.pragma('temp_store = MEMORY')
  db.pragma('cache_size = -65536')
  db.pragma('mmap_size = 268435456')
  db.pragma('wal_autocheckpoint = 2000')
}

/** What a catalog at `current` still needs (see migrate). */
export function pendingMigrations(current: number, migrations: Migration[], legacy: Migration[]): Migration[] {
  const init = migrations.find((m) => m.name === 'init')
  if (!init || current === 0 || current >= init.version) return migrations.filter((m) => m.version > current)
  const steps = legacy.filter((m) => m.version > current && m.version <= init.version)
  if (steps.at(-1)?.version !== init.version) throw new Error(`No upgrade path from catalog version ${current} to ${init.version}`)
  return [...steps, ...migrations.filter((m) => m.version > init.version)]
}

/**
 * Runs pending migrations, each in its own IMMEDIATE transaction. Backs up the catalog first.
 * `migrations` starts with an `init` baseline (the whole schema at its version) for new catalogs; a catalog created
 * before that baseline (0 < version < baseline) is brought up to it with the `legacy` steps instead, then continues
 * with whatever follows the baseline. Without an init baseline (tests with hand-picked files) the list runs as is.
 */
export function migrate(db: DB, migrations: Migration[], backupDir?: string, legacy: Migration[] = loadLegacyMigrations()): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT`)
  const current = Number(db.pragma('user_version', { simple: true }))
  const latest = migrations.at(-1)?.version ?? 0
  if (current > latest) throw new Error(t('core.catalog.schemaNewer', { current, latest }))
  const pending = pendingMigrations(current, migrations, legacy)
  if (!pending.length) return
  if (current > 0 && backupDir) {
    mkdirSync(backupDir, { recursive: true })
    const target = join(backupDir, `catalog-pre-${pending[0].version}-${Date.now()}.sqlite`)
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
  }
  for (const m of pending) {
    const checksum = createHash('sha256').update(m.sql).digest('hex')
    db.pragma('foreign_keys = OFF')
    db.transaction(() => {
      db.exec(m.sql)
      const fk = db.pragma('foreign_key_check')
      if (Array.isArray(fk) && fk.length) throw new Error(`Migration ${m.version} broke foreign keys`)
      db.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?,?,?,?)').run(m.version, m.name, checksum, Date.now())
      db.pragma(`user_version = ${m.version}`)
    }).immediate()
    db.pragma('foreign_keys = ON')
    log.info('migration applied', { version: m.version, name: m.name })
  }
}

/**
 * Prepared-statement cache bound to one connection, plus typed row helpers.
 * Row types (`R`) are declared by the caller and must match the SELECT list: SQLite rows are untyped,
 * so these generics are the single, explicit place where a row shape is asserted.
 */
export class Sql {
  private cache = new Map<string, Statement>()
  /** Plucked statements live in their own cache: `pluck()` mutates a statement, so sharing would leak into `q()`. */
  private plucked = new Map<string, Statement>()
  constructor(public db: DB) {}
  q<R = unknown>(sql: string): Statement<unknown[], R> {
    let s = this.cache.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.cache.set(sql, s)
    }
    return s as Statement<unknown[], R> // row shape declared by the caller (see class doc)
  }
  /** First row, or undefined when the query returns none. */
  get<R>(sql: string, ...params: unknown[]): R | undefined {
    return this.q<R>(sql).get(...params)
  }
  /** Every row. */
  all<R>(sql: string, ...params: unknown[]): R[] {
    return this.q<R>(sql).all(...params)
  }
  /** First column of every row (e.g. `SELECT id …` → `number[]`). */
  col<T = number>(sql: string, ...params: unknown[]): T[] {
    return this.pluck<T>(sql).all(...params)
  }
  /** First column of the first row; undefined when there is no row (aggregates always return one). */
  val<T = number>(sql: string, ...params: unknown[]): T | undefined {
    return this.pluck<T>(sql).get(...params)
  }
  tx<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }
  private pluck<T>(sql: string): Statement<unknown[], T> {
    let s = this.plucked.get(sql)
    if (!s) {
      s = this.db.prepare(sql).pluck()
      this.plucked.set(sql, s)
    }
    return s as Statement<unknown[], T> // first-column type declared by the caller (see class doc)
  }
}

export function openCatalog(dir: string, backupDir: string, cacheDir: string): Sql {
  // LIB-11: swap in a backup the user chose to restore (before migrations, which then upgrade it).
  applyPendingRestore(dir, backupDir, loadMigrations().at(-1)?.version ?? 0, cacheDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'catalog.sqlite')
  const fresh = !existsSync(file)
  const db = new Database(file)
  applyPragmas(db)
  if (!fresh) {
    const qc = db.pragma('quick_check', { simple: true })
    if (qc !== 'ok') log.error('catalog quick_check failed', qc)
  }
  migrate(db, loadMigrations(), backupDir)
  return new Sql(db)
}

/** Thumbnail cache DB (disposable). Core is the single writer; main reads it read-only. */
export function openThumbs(cacheDir: string): Sql {
  mkdirSync(cacheDir, { recursive: true })
  const db = new Database(join(cacheDir, 'thumbs.sqlite'))
  applyPragmas(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS thumbnails (
      photo_id INTEGER NOT NULL, tier INTEGER NOT NULL, version INTEGER NOT NULL,
      mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
      data BLOB NOT NULL, last_access INTEGER NOT NULL,
      PRIMARY KEY (photo_id, tier)) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ix_thumbs_lru ON thumbnails(last_access);
    CREATE TABLE IF NOT EXISTS previews (
      photo_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, path TEXT NOT NULL,
      bytes INTEGER NOT NULL, last_access INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS face_crops (
      face_id INTEGER PRIMARY KEY, data BLOB NOT NULL, created_at INTEGER NOT NULL) STRICT;
  `)
  return new Sql(db)
}

/** Thumbnail tiers: 0 = embedded EXIF thumbnail (fast path), 160/320 rendered by sharp, 1024 large grid/preview. */
export const THUMB_TIERS = { EXIF: 0, SMALL: 160, MEDIUM: 320, LARGE: 1024 } as const
