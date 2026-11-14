import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations, migrate } from '../src/core/db'
import { createBatch, recoverBatches, runBatch, type PlannedOp } from '../src/core/fileops/journal'

let dir: string
let dbDir: string
let db: Database.Database

function setup(names: string[]): Map<string, { fileId: number; photoId: number }> {
  const now = Date.now()
  const rootId = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', ?)`).run(dir, now).lastInsertRowid)
  const folderId = Number(db.prepare(`INSERT INTO folders(root_id, rel_path, name) VALUES (?, '', 'lib')`).run(rootId).lastInsertRowid)
  const out = new Map<string, { fileId: number; photoId: number }>()
  let photoId = 0
  for (const name of names) {
    writeFileSync(join(dir, name), name)
    const sidecar = name.endsWith('.xmp')
    if (!sidecar)
      photoId = Number(
        db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', ?, ?)`).run(name, now, now).lastInsertRowid
      )
    const fileId = Number(
      db
        .prepare(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?,?,?,?,?,?,?,?,1)`)
        .run(folderId, photoId, sidecar ? 'sidecar_xmp' : 'primary', name, name.toLowerCase(), name.split('.').pop(), name.length, now).lastInsertRowid
    )
    out.set(name, { fileId, photoId })
  }
  return out
}

const op = (files: Map<string, { fileId: number; photoId: number }>, from: string, to: string, role: PlannedOp['role'] = 'primary'): PlannedOp => ({
  fileId: files.get(from)!.fileId,
  photoId: files.get(from)!.photoId,
  role,
  from: join(dir, from),
  to: join(dir, to)
})

const onDisk = () =>
  readdirSync(dir)
    .filter((n) => !n.startsWith('.'))
    .sort()
const catalogNames = () => (db.prepare('SELECT name FROM files ORDER BY name').all() as { name: string }[]).map((r) => r.name)
const state = (id: number) => (db.prepare('SELECT state FROM file_ops_batches WHERE id = ?').get(id) as { state: string }).state
const rowStatus = (id: number) =>
  (db.prepare('SELECT status FROM file_ops_journal WHERE batch_id = ? ORDER BY id').all(id) as { status: string }[]).map((r) => r.status)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-journal-'))
  dbDir = mkdtempSync(join(tmpdir(), 'ck-journal-db-'))
  db = new Database(join(dbDir, 'catalog.sqlite'))
  migrate(db, loadMigrations())
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
  rmSync(dbDir, { recursive: true, force: true })
})

describe('journaled rename', () => {
  it('applies a swap with sidecars, keeps catalog rows, and undoes from the journal', () => {
    const f = setup(['a.jpg', 'a.xmp', 'b.jpg'])
    const ids = catalogNames().map((n) => f.get(n)!.fileId)
    const batch = createBatch(db, {
      label: 'Rename 2 files',
      template: '{name}',
      ops: [op(f, 'a.jpg', 'b.jpg'), op(f, 'a.xmp', 'b.xmp', 'sidecar_xmp'), op(f, 'b.jpg', 'a.jpg')]
    })
    const r = runBatch(db, batch, 'forward')
    expect(r).toMatchObject({ done: 3, failed: 0, state: 'applied' })
    expect(onDisk()).toEqual(['a.jpg', 'b.jpg', 'b.xmp'])
    // Same rows, new names (user data stays attached to the photo/file ids).
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('a.jpg')!.fileId)).toEqual({ name: 'b.jpg' })
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('b.jpg')!.fileId)).toEqual({ name: 'a.jpg' })
    expect((db.prepare('SELECT id FROM files ORDER BY id').all() as { id: number }[]).map((x) => x.id).sort()).toEqual([...ids].sort())

    const u = runBatch(db, batch, 'reverse')
    expect(u).toMatchObject({ done: 3, failed: 0, state: 'undone' })
    expect(onDisk()).toEqual(['a.jpg', 'a.xmp', 'b.jpg'])
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('a.jpg')!.fileId)).toEqual({ name: 'a.jpg' })
    expect(rowStatus(batch)).toEqual(['undone', 'undone', 'undone'])
  })

  it('fails a row whose target appeared meanwhile and keeps its sidecar with it', () => {
    const f = setup(['a.jpg', 'a.xmp', 'c.jpg'])
    const batch = createBatch(db, {
      label: 'r',
      template: null,
      ops: [op(f, 'a.jpg', 'x.jpg'), op(f, 'a.xmp', 'x.xmp', 'sidecar_xmp'), op(f, 'c.jpg', 'y.jpg')]
    })
    writeFileSync(join(dir, 'x.jpg'), 'someone else')
    const r = runBatch(db, batch, 'forward')
    expect(r).toMatchObject({ done: 1, failed: 2, state: 'partial' })
    expect(onDisk()).toEqual(['a.jpg', 'a.xmp', 'x.jpg', 'y.jpg'])
    expect(catalogNames()).toEqual(['a.jpg', 'a.xmp', 'y.jpg'])
    expect(rowStatus(batch)).toEqual(['failed', 'failed', 'applied'])
  })

  it('fails cleanly when a source is missing', () => {
    const f = setup(['a.jpg', 'b.jpg'])
    rmSync(join(dir, 'a.jpg'))
    const batch = createBatch(db, { label: 'r', template: null, ops: [op(f, 'a.jpg', 'x.jpg'), op(f, 'b.jpg', 'y.jpg')] })
    const r = runBatch(db, batch, 'forward')
    expect(r.errors[0].error).toBe('File not found')
    expect(r.state).toBe('partial')
    expect(onDisk()).toEqual(['y.jpg'])
  })
})

describe('crash recovery', () => {
  /** Simulates the start of a run: temp paths recorded, state set; then moves selected files by hand. */
  function interrupted(state: string, ops: PlannedOp[]): { batch: number; tmp: string[] } {
    const batch = createBatch(db, { label: 'r', template: null, ops })
    const rows = db.prepare('SELECT id FROM file_ops_journal WHERE batch_id = ? ORDER BY id').all(batch) as { id: number }[]
    const tmp = rows.map((r) => join(dir, `.ck-${batch}-${r.id}.tmp`))
    rows.forEach((r, i) => db.prepare('UPDATE file_ops_journal SET tmp_path = ? WHERE id = ?').run(tmp[i], r.id))
    db.prepare('UPDATE file_ops_batches SET state = ? WHERE id = ?').run(state, batch)
    return { batch, tmp }
  }

  it('rolls back an interrupted phase 1 (sources → temp names)', () => {
    const f = setup(['a.jpg', 'b.jpg'])
    const { batch, tmp } = interrupted('applying', [op(f, 'a.jpg', 'b.jpg'), op(f, 'b.jpg', 'a.jpg')])
    renameSync(join(dir, 'a.jpg'), tmp[0])
    db.prepare('UPDATE files SET name = ? WHERE id = ?').run(tmp[0].split('/').pop(), f.get('a.jpg')!.fileId)
    const r = recoverBatches(db)
    expect(r.batches).toEqual([batch])
    expect(onDisk()).toEqual(['a.jpg', 'b.jpg'])
    expect(readdirSync(dir).some((n) => n.startsWith('.ck-'))).toBe(false)
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('a.jpg')!.fileId)).toEqual({ name: 'a.jpg' })
    expect(state(batch)).toBe('failed')
    expect(rowStatus(batch)).toEqual(['failed', 'failed'])
  })

  it('rolls forward an interrupted phase 2 (temp names → targets)', () => {
    const f = setup(['a.jpg', 'b.jpg', 'c.jpg'])
    const { batch, tmp } = interrupted('committing', [op(f, 'a.jpg', 'b.jpg'), op(f, 'b.jpg', 'a.jpg'), op(f, 'c.jpg', 'd.jpg')])
    // Phase 1 finished for all; phase 2 moved the first to its target but crashed before the catalog update.
    renameSync(join(dir, 'a.jpg'), tmp[0])
    renameSync(join(dir, 'b.jpg'), tmp[1])
    renameSync(join(dir, 'c.jpg'), tmp[2])
    renameSync(tmp[0], join(dir, 'b.jpg'))
    db.prepare('UPDATE files SET name = ? WHERE id = ?').run(tmp[0].split('/').pop(), f.get('a.jpg')!.fileId)
    db.prepare('UPDATE files SET name = ? WHERE id = ?').run(tmp[1].split('/').pop(), f.get('b.jpg')!.fileId)
    db.prepare('UPDATE files SET name = ? WHERE id = ?').run(tmp[2].split('/').pop(), f.get('c.jpg')!.fileId)
    recoverBatches(db)
    expect(onDisk()).toEqual(['a.jpg', 'b.jpg', 'd.jpg'])
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('a.jpg')!.fileId)).toEqual({ name: 'b.jpg' })
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('b.jpg')!.fileId)).toEqual({ name: 'a.jpg' })
    expect(db.prepare('SELECT name FROM files WHERE id = ?').get(f.get('c.jpg')!.fileId)).toEqual({ name: 'd.jpg' })
    expect(state(batch)).toBe('applied')
    // The recovered batch is undoable as usual.
    expect(runBatch(db, batch, 'reverse').state).toBe('undone')
    expect(onDisk()).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
  })

  it('finishes an interrupted undo', () => {
    const f = setup(['a.jpg', 'b.jpg'])
    const batch = createBatch(db, { label: 'r', template: null, ops: [op(f, 'a.jpg', 'x.jpg'), op(f, 'b.jpg', 'y.jpg')] })
    expect(runBatch(db, batch, 'forward').state).toBe('applied')
    // Undo phase 1 done for both, phase 2 started: first file already back, second still at its temp name.
    const rows = db.prepare('SELECT id FROM file_ops_journal WHERE batch_id = ? ORDER BY id').all(batch) as { id: number }[]
    const tmp = rows.map((r) => join(dir, `.ck-${batch}-${r.id}.u.tmp`))
    rows.forEach((r, i) => db.prepare('UPDATE file_ops_journal SET tmp_path = ? WHERE id = ?').run(tmp[i], r.id))
    db.prepare(`UPDATE file_ops_batches SET state = 'undo_committing' WHERE id = ?`).run(batch)
    renameSync(join(dir, 'x.jpg'), join(dir, 'a.jpg'))
    renameSync(join(dir, 'y.jpg'), tmp[1])
    recoverBatches(db)
    expect(onDisk()).toEqual(['a.jpg', 'b.jpg'])
    expect(catalogNames()).toEqual(['a.jpg', 'b.jpg'])
    expect(state(batch)).toBe('undone')
  })

  it('rolls back an interrupted undo phase 1', () => {
    const f = setup(['a.jpg'])
    const batch = createBatch(db, { label: 'r', template: null, ops: [op(f, 'a.jpg', 'x.jpg')] })
    runBatch(db, batch, 'forward')
    const row = db.prepare('SELECT id FROM file_ops_journal WHERE batch_id = ?').get(batch) as { id: number }
    const tmp = join(dir, `.ck-${batch}-${row.id}.tmp`)
    db.prepare('UPDATE file_ops_journal SET tmp_path = ? WHERE id = ?').run(tmp, row.id)
    db.prepare(`UPDATE file_ops_batches SET state = 'undoing' WHERE id = ?`).run(batch)
    renameSync(join(dir, 'x.jpg'), tmp)
    recoverBatches(db)
    expect(onDisk()).toEqual(['x.jpg'])
    expect(catalogNames()).toEqual(['x.jpg'])
    expect(state(batch)).toBe('applied')
    expect(existsSync(tmp)).toBe(false)
  })

  it('marks never-started batches failed without touching files', () => {
    const f = setup(['a.jpg'])
    const batch = createBatch(db, { label: 'r', template: null, ops: [op(f, 'a.jpg', 'x.jpg')] })
    recoverBatches(db)
    expect(state(batch)).toBe('failed')
    expect(onDisk()).toEqual(['a.jpg'])
  })
})
