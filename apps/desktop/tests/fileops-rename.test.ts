import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations, migrate, Sql } from '../src/core/db'
import { core } from '../src/core/ctx'
import { applyRename, previewRename } from '../src/core/fileops/rename'
import { listBatches, undoBatch } from '../src/core/fileops/batches'

/** Rename planning + execution against a real catalog schema and a temp library folder. */

let lib: string
let dbDir: string
const ids: number[] = []

function addPhoto(folderId: number, name: string, taken: number, model: string | null, sidecar?: string): number {
  writeFileSync(join(lib, 'trip', name), name)
  const now = Date.now()
  const id = Number(
    core.sql.db
      .prepare(`INSERT INTO photos(uuid, media_type, format, taken_local, imported_at, updated_at, rating) VALUES (?, 'image', 'jpg', ?, 0, 0, 3)`)
      .run(name, taken).lastInsertRowid
  )
  const ins = core.sql.db.prepare(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?,?,?,?,?,?,1,?,1)`)
  ins.run(folderId, id, 'primary', name, name.toLowerCase(), name.split('.').pop()!.toLowerCase(), now)
  if (sidecar) {
    writeFileSync(join(lib, 'trip', sidecar), 'xmp')
    ins.run(folderId, id, 'sidecar_xmp', sidecar, sidecar.toLowerCase(), 'xmp', now)
  }
  if (model) core.sql.db.prepare(`INSERT INTO photo_metadata(photo_id, camera_model, extracted_with, extracted_at) VALUES (?, ?, 'test', 0)`).run(id, model)
  return id
}

beforeAll(() => {
  lib = mkdtempSync(join(tmpdir(), 'ck-rename-lib-'))
  dbDir = mkdtempSync(join(tmpdir(), 'ck-rename-db-'))
  mkdirSync(join(lib, 'trip'))
  const db = new Database(join(dbDir, 'catalog.sqlite'))
  migrate(db, loadMigrations())
  core.sql = new Sql(db)
  const rootId = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', 0)`).run(lib).lastInsertRowid)
  const folderId = Number(db.prepare(`INSERT INTO folders(root_id, rel_path, name) VALUES (?, 'trip', 'trip')`).run(rootId).lastInsertRowid)
  ids.push(addPhoto(folderId, 'IMG_2.CR2', Date.UTC(2025, 4, 2, 10), 'X-T5', 'IMG_2.xmp'))
  ids.push(addPhoto(folderId, 'IMG_2.JPG', Date.UTC(2025, 4, 2, 10), 'X-T5'))
  ids.push(addPhoto(folderId, 'IMG_1.JPG', Date.UTC(2025, 4, 1, 9), null))
  writeFileSync(join(lib, 'trip', '2025-05-02_002.txt'), 'not catalogued')
})
afterAll(() => {
  core.sql.db.close()
  rmSync(lib, { recursive: true, force: true })
  rmSync(dbDir, { recursive: true, force: true })
})

const options = { template: '{date}_{seq:3}', start: 1, sort: 'taken' as const, onConflict: 'suffix' as const, keepPairs: true }

describe('batch rename on a catalog', () => {
  it('previews in capture order with shared numbers for RAW+JPEG pairs', () => {
    const p = previewRename(ids, options)
    expect(p.error).toBeUndefined()
    expect(p.items.map((i) => [i.from, i.to, i.sidecars])).toEqual([
      ['IMG_1.JPG', '2025-05-01_001.JPG', 0],
      ['IMG_2.CR2', '2025-05-02_002.CR2', 1],
      ['IMG_2.JPG', '2025-05-02_002.JPG', 0]
    ])
    expect(previewRename(ids, { ...options, template: '{bogus}' }).error).toMatch(/Unknown token/)
  })

  it('renames files and sidecars on disk, updates the catalog, and undoes', async () => {
    const r = await applyRename(ids, options)
    expect(r).toMatchObject({ done: 4, failed: 0, state: 'applied' })
    expect(readdirSync(join(lib, 'trip')).sort()).toEqual([
      '2025-05-01_001.JPG',
      '2025-05-02_002.CR2',
      '2025-05-02_002.JPG',
      '2025-05-02_002.txt',
      '2025-05-02_002.xmp'
    ])
    const names = (core.sql.db.prepare('SELECT name FROM files ORDER BY name').all() as { name: string }[]).map((x) => x.name)
    expect(names).toEqual(['2025-05-01_001.JPG', '2025-05-02_002.CR2', '2025-05-02_002.JPG', '2025-05-02_002.xmp'])
    // Renaming again with the same template is a no-op.
    expect(previewRename(ids, options).unchanged).toBe(3)
    const [batch] = listBatches()
    expect(batch).toMatchObject({ label: 'Rename 3 files', state: 'applied', canUndo: true, applied: 4 })
    const u = await undoBatch(batch.id)
    expect(u).toMatchObject({ done: 4, state: 'undone' })
    expect(readdirSync(join(lib, 'trip')).sort()).toEqual(['2025-05-02_002.txt', 'IMG_1.JPG', 'IMG_2.CR2', 'IMG_2.JPG', 'IMG_2.xmp'])
    expect(listBatches()[0].canUndo).toBe(false)
  })

  it('blocks read-only roots', () => {
    core.sql.db.prepare('UPDATE roots SET read_only = 1').run()
    const p = previewRename(ids, options)
    expect(p.blocked).toBe(3)
    expect(p.items[0].reason).toMatch(/read-only/)
    core.sql.db.prepare('UPDATE roots SET read_only = 0').run()
  })
})
