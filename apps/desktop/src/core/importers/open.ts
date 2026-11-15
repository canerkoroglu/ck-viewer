import Database from 'better-sqlite3'
import type { Database as DB } from 'better-sqlite3'
import { constants, copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { RpcError } from '@shared/rpc'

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

export function openSourceSnapshot(path: string): SourceDb {
  const st = statSync(path, { throwIfNoEntry: false })
  if (!st?.isFile()) throw new RpcError('VALIDATION', 'Catalog file not found')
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
    throw new RpcError(
      'VALIDATION',
      `Cannot read catalog (${err instanceof Error ? err.message : String(err)}). If the other app is writing to it, close it and retry.`
    )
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
