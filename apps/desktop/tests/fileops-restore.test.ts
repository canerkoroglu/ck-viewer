import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations, migrate } from '../src/core/db'
import { applyPendingRestore, RESTORE_MARKER, RESTORE_RESULT } from '../src/core/fileops/restore'

let root: string
let catalogDir: string
let backupDir: string
const latest = loadMigrations().at(-1)!.version

function catalog(): Database.Database {
  const db = new Database(join(catalogDir, 'catalog.sqlite'))
  db.pragma('journal_mode = WAL')
  migrate(db, loadMigrations())
  return db
}
const addPhoto = (db: Database.Database, uuid: string) =>
  db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', 0, 0)`).run(uuid)
const photos = (file: string) => {
  const db = new Database(file, { readonly: true })
  try {
    return (db.prepare('SELECT uuid FROM photos ORDER BY uuid').all() as { uuid: string }[]).map((r) => r.uuid)
  } finally {
    db.close()
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ck-restore-'))
  catalogDir = join(root, 'catalog')
  backupDir = join(root, 'backups')
  mkdirSync(catalogDir)
  mkdirSync(backupDir)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('catalog restore on next start', () => {
  it('swaps the backup in, keeps the current catalog, clears derived thumbnails', () => {
    const db = catalog()
    addPhoto(db, 'a')
    db.exec(`VACUUM INTO '${join(backupDir, 'catalog-20260101-000000.sqlite')}'`)
    addPhoto(db, 'b') // still in the WAL when the restore runs
    db.close()
    mkdirSync(join(root, 'cache'))
    const thumbs = new Database(join(root, 'cache', 'thumbs.sqlite'))
    thumbs.exec("CREATE TABLE thumbnails (photo_id INTEGER, tier INTEGER, data BLOB); INSERT INTO thumbnails VALUES (1, 160, x'00')")
    thumbs.close()
    writeFileSync(join(catalogDir, RESTORE_MARKER), JSON.stringify({ file: 'catalog-20260101-000000.sqlite', requestedAt: 1 }))

    const r = applyPendingRestore(catalogDir, backupDir, latest, join(root, 'cache'))
    expect(r?.ok).toBe(true)
    expect(photos(join(catalogDir, 'catalog.sqlite'))).toEqual(['a'])
    expect(r?.savedAs).toMatch(/^catalog-before-restore-\d{8}-\d{6}\.sqlite$/)
    expect(photos(join(backupDir, r!.savedAs!))).toEqual(['a', 'b'])
    expect(existsSync(join(catalogDir, RESTORE_MARKER))).toBe(false)
    expect(existsSync(join(catalogDir, RESTORE_RESULT))).toBe(true)
    const t = new Database(join(root, 'cache', 'thumbs.sqlite'), { readonly: true })
    expect(t.prepare('SELECT count(*) AS n FROM thumbnails').get()).toEqual({ n: 0 })
    t.close()
  })

  it('does nothing without a marker', () => {
    expect(applyPendingRestore(catalogDir, backupDir, latest, join(root, 'cache'))).toBeNull()
  })

  it('rejects path traversal and keeps the current catalog', () => {
    const db = catalog()
    addPhoto(db, 'a')
    db.close()
    writeFileSync(join(catalogDir, RESTORE_MARKER), JSON.stringify({ file: '../catalog/catalog.sqlite', requestedAt: 1 }))
    const r = applyPendingRestore(catalogDir, backupDir, latest, join(root, 'cache'))
    expect(r?.ok).toBe(false)
    expect(photos(join(catalogDir, 'catalog.sqlite'))).toEqual(['a'])
    expect(existsSync(join(catalogDir, RESTORE_MARKER))).toBe(false)
  })

  it('refuses a backup from a newer app version', () => {
    const db = catalog()
    addPhoto(db, 'a')
    db.close()
    const newer = new Database(join(backupDir, 'catalog-newer.sqlite'))
    newer.exec('CREATE TABLE photos (id INTEGER PRIMARY KEY, uuid TEXT); CREATE TABLE processing_state (task TEXT, photo_id INTEGER)')
    newer.pragma(`user_version = ${latest + 1}`)
    newer.close()
    writeFileSync(join(catalogDir, RESTORE_MARKER), JSON.stringify({ file: 'catalog-newer.sqlite', requestedAt: 1 }))
    const r = applyPendingRestore(catalogDir, backupDir, latest, join(root, 'cache'))
    expect(r?.ok).toBe(false)
    expect(r?.error).toMatch(/newer/)
    expect(photos(join(catalogDir, 'catalog.sqlite'))).toEqual(['a'])
    expect(readdirSync(backupDir).some((n) => n.startsWith('catalog-before-restore'))).toBe(false)
  })

  it('refuses a database without a schema version or without CK tables', () => {
    const db = catalog()
    addPhoto(db, 'a')
    db.close()
    const other = (name: string, ddl: string, version: number) => {
      const o = new Database(join(backupDir, name))
      o.exec(ddl)
      o.pragma(`user_version = ${version}`)
      o.close()
    }
    // Another app's database that happens to have a `photos` table (and even CK's other table name) at version 0.
    other('catalog-v0.sqlite', 'CREATE TABLE photos (id INTEGER PRIMARY KEY, uuid TEXT); CREATE TABLE processing_state (task TEXT)', 0)
    other('catalog-foreign.sqlite', 'CREATE TABLE photos (id INTEGER PRIMARY KEY, uuid TEXT)', 3)
    for (const [file, error] of [
      ['catalog-v0.sqlite', /no schema version/],
      ['catalog-foreign.sqlite', /not a CK Viewer catalog/]
    ] as const) {
      writeFileSync(join(catalogDir, RESTORE_MARKER), JSON.stringify({ file, requestedAt: 1 }))
      const r = applyPendingRestore(catalogDir, backupDir, latest, join(root, 'cache'))
      expect(r?.ok).toBe(false)
      expect(r?.error).toMatch(error)
      expect(photos(join(catalogDir, 'catalog.sqlite'))).toEqual(['a'])
    }
    expect(readdirSync(backupDir).some((n) => n.startsWith('catalog-before-restore'))).toBe(false)
  })
})
