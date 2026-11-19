import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations, migrate } from '../src/core/db'
import { createBatch, pruneEmptyFolders, recoverBatches, runBatch, runBatchInChunks, type PlannedOp } from '../src/core/fileops/journal'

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

describe('journaled moves (organize into folders)', () => {
  type Files = Map<string, { fileId: number; photoId: number }>

  /** Root `dir` with catalog folders '' and 'a'; the files live in a/. */
  function setupMove(names: string[]): Files {
    const now = Date.now()
    const rootId = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', ?)`).run(dir, now).lastInsertRowid)
    const top = Number(db.prepare(`INSERT INTO folders(root_id, rel_path, name) VALUES (?, '', '')`).run(rootId).lastInsertRowid)
    const a = Number(db.prepare(`INSERT INTO folders(root_id, parent_id, rel_path, name) VALUES (?, ?, 'a', 'a')`).run(rootId, top).lastInsertRowid)
    mkdirSync(join(dir, 'a'))
    const out: Files = new Map()
    let photoId = 0
    for (const name of names) {
      writeFileSync(join(dir, 'a', name), name)
      const sidecar = name.endsWith('.xmp')
      if (!sidecar)
        photoId = Number(
          db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, rating) VALUES (?, 'image', 'jpg', ?, ?, 4)`).run(name, now, now)
            .lastInsertRowid
        )
      const fileId = Number(
        db
          .prepare(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?,?,?,?,?,?,?,?,1)`)
          .run(a, photoId, sidecar ? 'sidecar_xmp' : 'primary', name, name.toLowerCase(), name.split('.').pop(), name.length, now).lastInsertRowid
      )
      out.set(name, { fileId, photoId })
    }
    return out
  }

  const mv = (f: Files, name: string, to: string, role: PlannedOp['role'] = 'primary'): PlannedOp => ({
    fileId: f.get(name)!.fileId,
    photoId: f.get(name)!.photoId,
    role,
    from: join(dir, 'a', name),
    to: join(dir, to)
  })
  /** Catalog location of a file row, relative to the library folder. */
  const where = (fileId: number) =>
    db
      .prepare<unknown[], string>(
        `SELECT CASE d.rel_path WHEN '' THEN f.name ELSE d.rel_path || '/' || f.name END FROM files f JOIN folders d ON d.id = f.folder_id WHERE f.id = ?`
      )
      .pluck()
      .get(fileId)
  const folderRow = (rel: string) =>
    db.prepare('SELECT id, parent_id, name, photo_count FROM folders WHERE rel_path = ?').get(rel) as
      { id: number; parent_id: number | null; name: string; photo_count: number } | undefined

  it('moves files with sidecars into new folders in place in the catalog, and undoes', () => {
    const f = setupMove(['x.jpg', 'x.xmp', 'y.jpg'])
    const batch = createBatch(db, {
      op: 'move',
      label: 'Organize',
      template: '{date:YYYY/MM}',
      ops: [mv(f, 'x.jpg', '2025/05/x.jpg'), mv(f, 'x.xmp', '2025/05/x.xmp', 'sidecar_xmp'), mv(f, 'y.jpg', 'b/y.jpg')]
    })
    const r = runBatch(db, batch, 'forward')
    expect(r).toMatchObject({ done: 3, failed: 0, state: 'applied' })
    expect(readdirSync(join(dir, '2025', '05')).sort()).toEqual(['x.jpg', 'x.xmp'])
    expect(readdirSync(join(dir, 'a'))).toEqual([])
    expect(r.createdDirs.sort()).toEqual([join(dir, '2025'), join(dir, '2025', '05'), join(dir, 'b')])
    expect(r.leftDirs).toEqual([join(dir, 'a')])
    // Same rows (ids, photos, ratings), new folders with a parent chain and counts.
    expect(where(f.get('x.jpg')!.fileId)).toBe('2025/05/x.jpg')
    expect(where(f.get('x.xmp')!.fileId)).toBe('2025/05/x.xmp')
    expect(where(f.get('y.jpg')!.fileId)).toBe('b/y.jpg')
    expect(folderRow('2025/05')).toMatchObject({ name: '05', parent_id: folderRow('2025')!.id, photo_count: 1 })
    expect(folderRow('2025')!.parent_id).toBe(folderRow('')!.id)
    expect(folderRow('a')!.photo_count).toBe(0)
    expect((db.prepare('SELECT count(*) AS n FROM photos WHERE rating = 4').get() as { n: number }).n).toBe(2)

    // Emptied source folder goes (disk + catalog); undo brings it back.
    expect(pruneEmptyFolders(db, r.leftDirs)).toEqual([join(dir, 'a')])
    expect(existsSync(join(dir, 'a'))).toBe(false)
    expect(folderRow('a')).toBeUndefined()
    const u = runBatch(db, batch, 'reverse')
    expect(u).toMatchObject({ done: 3, failed: 0, state: 'undone' })
    expect(readdirSync(join(dir, 'a')).sort()).toEqual(['x.jpg', 'x.xmp', 'y.jpg'])
    expect(where(f.get('x.jpg')!.fileId)).toBe('a/x.jpg')
    expect(folderRow('a')).toMatchObject({ parent_id: folderRow('')!.id, photo_count: 2 })
    // Undo removes the folders the move created (never the library folder itself).
    expect(pruneEmptyFolders(db, u.leftDirs, new Set(r.createdDirs)).sort()).toEqual([join(dir, '2025'), join(dir, '2025', '05'), join(dir, 'b')])
    expect(readdirSync(dir).sort()).toEqual(['a'])
    expect(folderRow('2025')).toBeUndefined()
  })

  /** A move batch left in `phase` with its first `staged` files at their temp names; catalog rows not updated yet. */
  function interruptedMove(phase: string, ops: PlannedOp[], staged: number): { batch: number; tmp: string[] } {
    const batch = createBatch(db, { op: 'move', label: 'm', template: null, ops })
    const rows = db.prepare('SELECT id FROM file_ops_journal WHERE batch_id = ? ORDER BY id').all(batch) as { id: number }[]
    const tmp = rows.map((r, i) => join(dirname(ops[i].to), `.ck-${batch}-${r.id}.tmp`))
    rows.forEach((r, i) => db.prepare('UPDATE file_ops_journal SET tmp_path = ? WHERE id = ?').run(tmp[i], r.id))
    db.prepare('UPDATE file_ops_batches SET state = ? WHERE id = ?').run(phase, batch)
    for (let i = 0; i < staged; i++) {
      mkdirSync(dirname(ops[i].to), { recursive: true })
      renameSync(ops[i].from, tmp[i])
    }
    return { batch, tmp }
  }

  it('rolls back an interrupted move phase 1', () => {
    const f = setupMove(['x.jpg', 'y.jpg'])
    const { batch, tmp } = interruptedMove('applying', [mv(f, 'x.jpg', '2025/x.jpg'), mv(f, 'y.jpg', '2025/y.jpg')], 1)
    expect(recoverBatches(db).batches).toEqual([batch])
    expect(readdirSync(join(dir, 'a')).sort()).toEqual(['x.jpg', 'y.jpg'])
    expect(existsSync(tmp[0])).toBe(false)
    expect(where(f.get('x.jpg')!.fileId)).toBe('a/x.jpg')
    expect(state(batch)).toBe('failed')
  })

  it('rolls forward an interrupted move phase 2 and stays undoable', () => {
    const f = setupMove(['x.jpg', 'x.xmp', 'y.jpg'])
    const ops = [mv(f, 'x.jpg', '2025/x.jpg'), mv(f, 'x.xmp', '2025/x.xmp', 'sidecar_xmp'), mv(f, 'y.jpg', 'b/y.jpg')]
    const { batch, tmp } = interruptedMove('committing', ops, 3)
    // Phase 2 had moved the first file to its target when the app died.
    renameSync(tmp[0], ops[0].to)
    recoverBatches(db)
    expect(readdirSync(join(dir, '2025')).sort()).toEqual(['x.jpg', 'x.xmp'])
    expect(readdirSync(join(dir, 'b'))).toEqual(['y.jpg'])
    expect(where(f.get('x.jpg')!.fileId)).toBe('2025/x.jpg')
    expect(where(f.get('x.xmp')!.fileId)).toBe('2025/x.xmp')
    expect(where(f.get('y.jpg')!.fileId)).toBe('b/y.jpg')
    expect(state(batch)).toBe('applied')
    expect(runBatch(db, batch, 'reverse').state).toBe('undone')
    expect(readdirSync(join(dir, 'a')).sort()).toEqual(['x.jpg', 'x.xmp', 'y.jpg'])
    expect(where(f.get('y.jpg')!.fileId)).toBe('a/y.jpg')
  })

  it('stops between chunks when cancelled; the moved part stays undoable', async () => {
    const f = setupMove(['x.jpg', 'y.jpg'])
    const batch = createBatch(db, { op: 'move', label: 'm', template: null, ops: [mv(f, 'x.jpg', 'b/x.jpg'), mv(f, 'y.jpg', 'b/y.jpg')] })
    const progress: number[] = []
    const r = await runBatchInChunks(db, batch, 'forward', {
      size: 1,
      checkpoint: () => Promise.reject(new Error('cancelled')),
      progress: (done) => progress.push(done)
    })
    expect(r).toMatchObject({ done: 1, failed: 0, cancelled: true, state: 'partial' })
    expect(progress).toEqual([0, 1])
    expect(rowStatus(batch)).toEqual(['applied', 'failed'])
    expect(readdirSync(join(dir, 'a'))).toEqual(['y.jpg'])
    expect(runBatch(db, batch, 'reverse')).toMatchObject({ done: 1, state: 'undone' })
    expect(readdirSync(join(dir, 'a')).sort()).toEqual(['x.jpg', 'y.jpg'])
  })

  it('keeps folders that still hold something and never removes the library folder', () => {
    setupMove(['x.jpg'])
    mkdirSync(join(dir, 'empty', 'deeper'), { recursive: true })
    writeFileSync(join(dir, 'empty', 'deeper', '.DS_Store'), '')
    expect(pruneEmptyFolders(db, [join(dir, 'a'), join(dir, 'empty', 'deeper'), dir]).sort()).toEqual([join(dir, 'empty'), join(dir, 'empty', 'deeper')])
    expect(readdirSync(dir)).toEqual(['a'])
  })
})
