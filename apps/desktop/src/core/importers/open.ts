import Database from 'better-sqlite3'
import type { Database as DB } from 'better-sqlite3'
import { constants, copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'

/**
 * Read-only access to a foreign catalog (Lightroom/digiKam may have it open and locked).
 *
 * Approach: snapshot the database file (plus any `-wal` / `-journal`) into a private temp dir —
 * an APFS copy-on-write clone where available, so multi-GB catalogs copy instantly — and open the
 * snapshot with `query_only`. The original is only ever read as bytes: no SQLite connection, no lock,
 * no WAL checkpoint or hot-journal rollback can touch it. Opening `?immutable=1` in place was rejected
 * because it ignores a live WAL (stale data) and still races the writer.
 */
export interface SourceDb {
  db: DB
  close(): void
}

/**
 * macOS privacy (TCC) refuses reads inside protected places — the Photos library above all — with EPERM/EACCES until
 * the app has Full Disk Access. Such errors become a PERMISSION error with `details.fullDiskAccess` (the UI offers to
 * open System Settings › Privacy & Security › Full Disk Access).
 */
export function isAccessDenied(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? err.code : null
  return code === 'EPERM' || code === 'EACCES'
}

export const fullDiskAccessError = (): RpcError => new RpcError('PERMISSION', t('core.importers.errors.fullDiskAccess'), { fullDiskAccess: true })

export function openSourceSnapshot(path: string): SourceDb {
  let st
  try {
    st = statSync(path, { throwIfNoEntry: false })
  } catch (err) {
    if (isAccessDenied(err)) throw fullDiskAccessError()
    throw err
  }
  if (!st?.isFile()) throw new RpcError('VALIDATION', t('core.importers.errors.fileNotFound'))
  const dir = mkdtempSync(join(tmpdir(), 'ck-import-'))
  const copy = join(dir, basename(path))
  try {
    for (const suffix of ['', '-wal', '-journal']) {
      if (suffix && !existsSync(path + suffix)) continue
      copyFileSync(path + suffix, copy + suffix, constants.COPYFILE_FICLONE)
    }
    // Read-write on the private copy so SQLite can replay a copied WAL / roll back a hot journal.
    const db = new Database(copy, { fileMustExist: true })
    db.pragma('query_only = ON')
    const header = db.pragma('schema_version', { simple: true })
    if (typeof header !== 'number') throw new Error('not a database')
    return {
      db,
      close() {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    if (err instanceof RpcError) throw err
    if (isAccessDenied(err)) throw fullDiskAccessError()
    throw new RpcError('VALIDATION', t('core.importers.errors.cannotRead', { error: err instanceof Error ? err.message : String(err) }))
  }
}

export function hasTable(db: DB, name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)
}

export function columnsOf(db: DB, table: string): Set<string> {
  // Table names are compile-time constants from the readers (never user input).
  return new Set(
    db
      .prepare<unknown[], { name: string }>(`PRAGMA table_info("${table}")`)
      .all()
      .map((c) => c.name)
  )
}
