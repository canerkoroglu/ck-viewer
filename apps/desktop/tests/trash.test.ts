import Database from 'better-sqlite3'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations, migrate } from '../src/core/db'
import {
  applySnapshot,
  captureSnapshots,
  findInRecycleBin,
  findInTrash,
  keepBothName,
  parseSnapshot,
  trashDirsFor,
  trashNameRank
} from '../src/core/trash/logic'
import { readDetails, writeDetails } from '../src/core/shows/store'
import { normDetails } from '@shared/event-details'

function catalog(): Database.Database {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db, loadMigrations())
  return db
}

const addPhoto = (db: Database.Database, uuid: string) =>
  Number(db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', 0, 0)`).run(uuid).lastInsertRowid)
const addTag = (db: Database.Database, name: string, path = name) =>
  Number(
    db.prepare(`INSERT INTO tags(uuid, name, name_fold, path, created_at) VALUES (?,?,?,?,0)`).run(`t-${name}-${Math.random()}`, name, name.toLowerCase(), path)
      .lastInsertRowid
  )
const addAlbum = (db: Database.Database, uuid: string, name: string) =>
  Number(db.prepare(`INSERT INTO albums(uuid, kind, name, created_at, updated_at) VALUES (?, 'album', ?, 0, 0)`).run(uuid, name).lastInsertRowid)
const tagPhoto = (db: Database.Database, photo: number, tag: number, status: string, source: string, confidence: number | null = null) =>
  db
    .prepare(`INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?,?,?,?,?,0)`)
    .run(photo, tag, status, source, confidence)

describe('trash snapshot → restore mapping', () => {
  it('captures user state and re-applies it to the re-registered photo', () => {
    const db = catalog()
    const p = addPhoto(db, 'old')
    db.prepare(
      `UPDATE photos SET rating = 4, color_label = 'green', flag = 'pick', favorite = 1, title = 'Colosseum', caption = 'At dusk',
      taken_local = 1700000000000, taken_offset_min = 120, taken_source = 'user' WHERE id = ?`
    ).run(p)
    const rome = addTag(db, 'Rome', 'Places|Italy|Rome')
    const sunset = addTag(db, 'Sunset')
    const cat = addTag(db, 'cat')
    const gone = addTag(db, 'Temporary')
    tagPhoto(db, p, rome, 'accepted', 'user')
    tagPhoto(db, p, sunset, 'accepted', 'xmp')
    tagPhoto(db, p, cat, 'suggested', 'ai_local', 0.7)
    tagPhoto(db, p, gone, 'rejected', 'ai_local', 0.4)
    const trip = addAlbum(db, 'album-trip', 'Italy 2025')
    db.prepare('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?,?,?,0)').run(trip, p, 3.5)

    const snap = captureSnapshots(db, [p, 999]).get(p)!
    expect(captureSnapshots(db, [999]).size).toBe(0)
    expect(snap.tags.map((t) => t.path)).toEqual(['Places|Italy|Rome', 'Sunset', 'Temporary']) // suggestions are not kept
    expect(snap.taken).toEqual({ local: 1700000000000, offsetMin: 120 })
    // Stored as JSON in trash_items.snapshot.
    const stored = parseSnapshot(JSON.stringify(snap))!
    expect(stored).toEqual(snap)
    expect(parseSnapshot('{"v":1}')).toBeNull()
    expect(parseSnapshot('nope')).toBeNull()

    // Trash: the photo row goes; meanwhile the "Sunset" tag is re-created (new id, same path) and "Temporary" deleted.
    db.prepare('DELETE FROM photos WHERE id = ?').run(p)
    db.prepare('DELETE FROM tags WHERE id IN (?, ?)').run(sunset, gone)
    const sunset2 = addTag(db, 'Sunset')
    const q = addPhoto(db, 'new')
    db.prepare(`UPDATE photos SET taken_local = 5, taken_source = 'exif' WHERE id = ?`).run(q)

    const r = applySnapshot(db, q, stored, 42)
    expect(r).toEqual({ tags: 2, albums: 1, labels: 0, missing: 1 })
    const row = db
      .prepare(
        'SELECT rating, color_label, flag, favorite, hidden, title, caption, taken_local, taken_offset_min, taken_source, user_rev FROM photos WHERE id = ?'
      )
      .get(q)
    expect(row).toEqual({
      rating: 4,
      color_label: 'green',
      flag: 'pick',
      favorite: 1,
      hidden: 0,
      title: 'Colosseum',
      caption: 'At dusk',
      taken_local: 1700000000000,
      taken_offset_min: 120,
      taken_source: 'user',
      user_rev: 1
    })
    const tags = db.prepare('SELECT tag_id, status, source FROM photo_tags WHERE photo_id = ? ORDER BY tag_id').all(q)
    expect(tags).toEqual([
      { tag_id: rome, status: 'accepted', source: 'user' },
      { tag_id: sunset2, status: 'accepted', source: 'xmp' }
    ])
    expect((db.prepare('SELECT photo_count FROM tags WHERE id = ?').get(rome) as { photo_count: number }).photo_count).toBe(1)
    expect(db.prepare('SELECT album_id, position FROM album_photos WHERE photo_id = ?').all(q)).toEqual([{ album_id: trip, position: 3.5 }])

    // Applying twice (watcher scan + Put Back) is harmless.
    expect(applySnapshot(db, q, stored)).toEqual({ tags: 0, albums: 0, labels: 0, missing: 1 })
  })

  it('leaves metadata-derived capture times alone', () => {
    const db = catalog()
    const p = addPhoto(db, 'a')
    db.prepare(`UPDATE photos SET taken_local = 9, taken_source = 'exif' WHERE id = ?`).run(p)
    const snap = captureSnapshots(db, [p]).get(p)!
    expect(snap.taken).toBeNull()
    const q = addPhoto(db, 'b')
    applySnapshot(db, q, snap)
    expect(db.prepare('SELECT taken_local, taken_source FROM photos WHERE id = ?').get(q)).toEqual({ taken_local: null, taken_source: null })
  })

  it('keeps creator, copyright, custom labels and event details across Trash and Put Back', () => {
    const db = catalog()
    const p = addPhoto(db, 'show')
    db.prepare(`UPDATE photos SET creator = 'Caner', copyright = '© 2026 Caner' WHERE id = ?`).run(p)
    const label = Number(db.prepare(`INSERT INTO custom_labels(name, name_fold) VALUES ('Print', 'print')`).run().lastInsertRowid)
    db.prepare('INSERT INTO photo_custom_labels(photo_id, label_id) VALUES (?, ?)').run(p, label)
    const show = normDetails({
      type: 'concert',
      name: 'Şebnem Ferah',
      cast: ['Şebnem Ferah'],
      date: '2026-11-17',
      venue: 'Küçük Çiftlik Park',
      city: 'İstanbul',
      country: 'TR'
    })
    writeDetails(db, p, show)
    const snap = parseSnapshot(JSON.stringify(captureSnapshots(db, [p]).get(p)))!

    db.prepare('DELETE FROM photos WHERE id = ?').run(p)
    const q = addPhoto(db, 'show-back')
    expect(applySnapshot(db, q, snap)).toEqual({ tags: 0, albums: 0, labels: 1, missing: 0 })
    expect(db.prepare('SELECT creator, copyright FROM photos WHERE id = ?').get(q)).toEqual({ creator: 'Caner', copyright: '© 2026 Caner' })
    expect(db.prepare('SELECT label_id FROM photo_custom_labels WHERE photo_id = ?').all(q)).toEqual([{ label_id: label }])
    expect(readDetails(db, q)).toEqual(show)
    // Snapshots written before these fields existed still parse and restore what they hold.
    const { creator: _c, copyright: _r, customLabels: _l, event: _e, ...old } = snap
    expect(parseSnapshot(JSON.stringify(old))).toEqual(old)
  })

  it('the trash_items table accepts a record', () => {
    const db = catalog()
    db.prepare(
      `INSERT INTO trash_items(batch_id, photo_id, root_id, rel_dir, original_path, name, size, snapshot, trashed_at) VALUES (1, 5, 1, 'a/b', '/x/a/b/c.jpg', 'c.jpg', 10, '{}', 0)`
    ).run()
    expect(db.prepare(`SELECT status FROM trash_items`).get()).toEqual({ status: 'trashed' })
  })
})

describe('trash name matching', () => {
  it.each([
    ['IMG_0001.jpg', 0],
    ['img_0001.JPG', 0],
    ['IMG_0001 2.jpg', 1],
    ['IMG_0001 17.jpg', 1],
    ['IMG_0001 copy.jpg', 1],
    ['IMG_0001 copy 3.jpg', 1],
    ['IMG_0001 14.03.21.jpg', 1],
    ['IMG_0001 2.03.21 PM.jpg', 1],
    ['IMG_0001 2.03.21\u202fPM.jpg', 1],
    ['IMG_0001 10.21.33 AM 2.jpg', 1],
    ['IMG_00012.jpg', -1],
    ['IMG_0001 holiday.jpg', -1],
    ['IMG_0001.jpg.png', -1],
    ['IMG_0002.jpg', -1],
    ['IMG_0001 2.png', -1]
  ])('%s → %i', (candidate, rank) => {
    expect(trashNameRank('IMG_0001.jpg', candidate)).toBe(rank)
  })

  it('handles names without an extension and decomposed Unicode', () => {
    expect(trashNameRank('README', 'README 2')).toBe(1)
    expect(trashNameRank('Café.jpg', 'Cafe\u0301 2.jpg')).toBe(1)
  })

  it('knows where macOS puts trashed items', () => {
    expect(trashDirsFor('/Users/ck/Pictures/a.jpg', '/Users/ck', 501)).toEqual([normalize('/Users/ck/.Trash')])
    expect(trashDirsFor('/Volumes/Photos SSD/2025/a.jpg', '/Users/ck', 501)).toEqual(['/Volumes/Photos SSD/.Trashes/501', '/Users/ck/.Trash'].map(normalize))
  })

  it('picks a free "Keep Both" name', () => {
    const taken = new Set(['a 2.jpg', 'a 3.jpg'])
    expect(keepBothName('a.jpg', (n) => taken.has(n))).toBe('a 4.jpg')
    expect(keepBothName('notes', () => false)).toBe('notes 2')
  })
})

describe('trash locator', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ck-trash-'))
  })
  afterEach(() => {
    try {
      chmodSync(join(root, 'locked'), 0o755)
    } catch {
      /* not created */
    }
    rmSync(root, { recursive: true, force: true })
  })
  const put = (dir: string, name: string, bytes: number) => {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, name), Buffer.alloc(bytes, 1))
    return join(root, dir, name)
  }

  it('finds the exact name first, then suffixed variants with the right size', async () => {
    put('trash', 'IMG_0001.jpg', 10) // same name, different file (size)
    const suffixed = put('trash', 'IMG_0001 2.jpg', 20)
    put('trash', 'IMG_00012.jpg', 20)
    put('trash', 'other.jpg', 20)
    const dirs = [join(root, 'trash')]
    expect(await findInTrash(dirs, 'IMG_0001.jpg', 20, Date.now())).toEqual({ path: suffixed })
    const exact = put('trash', 'IMG_0001.jpg', 20)
    expect(await findInTrash(dirs, 'IMG_0001.jpg', 20, Date.now())).toEqual({ path: exact })
    expect(await findInTrash(dirs, 'IMG_0001.jpg', 99, Date.now())).toBeNull()
  })

  it('prefers the variant moved in closest to the recorded time, and the volume trash before the home trash', async () => {
    const a = put('vol', 'DSC 2.jpg', 5)
    await new Promise((r) => setTimeout(r, 30)) // the two must differ in time
    const b = put('vol', 'DSC 3.jpg', 5)
    const home = put('home', 'DSC.jpg', 5)
    const vol = join(root, 'vol')
    expect(await findInTrash([vol], 'DSC.jpg', 5, statSync(b).ctimeMs + 1)).toEqual({ path: b })
    expect(await findInTrash([vol], 'DSC.jpg', 5, statSync(a).ctimeMs - 1000)).toEqual({ path: a })
    expect(await findInTrash([vol, join(root, 'home')], 'DSC.jpg', 5, 0)).not.toEqual({ path: home })
    expect(await findInTrash([join(root, 'missing'), join(root, 'home')], 'DSC.jpg', 5, 0)).toEqual({ path: home })
  })

  it('finds a file in a Windows Recycle Bin by its original path, the newest matching record first', async () => {
    const bin = join(root, '$Recycle.Bin')
    const user = join(bin, 'S-1-5-21-1')
    mkdirSync(user, { recursive: true })
    const record = (id: string, original: string, size: number, mtime: number, kept = size) => {
      const head = Buffer.alloc(28)
      head.writeBigInt64LE(2n, 0)
      head.writeBigInt64LE(BigInt(size), 8)
      head.writeUInt32LE(original.length + 1, 24)
      const info = join(user, `$I${id}.jpg`)
      writeFileSync(info, Buffer.concat([head, Buffer.from(original + '\0', 'utf16le')]))
      utimesSync(info, mtime / 1000, mtime / 1000)
      const path = join(user, `$R${id}.jpg`)
      if (kept >= 0) writeFileSync(path, Buffer.alloc(kept))
      return { path, info }
    }
    const photo = 'D:\\Fotoğraflar\\IMG_1.jpg'
    record('AAAAAA', photo, 20, 1_000_000)
    const wanted = record('BBBBBB', photo, 20, 2_000_000)
    record('CCCCCC', 'D:\\Other\\IMG_1.jpg', 20, 2_000_000)
    record('DDDDDD', photo, 30, 2_000_000)
    record('EEEEEE', photo, 20, 2_100_000, -1) // emptied: only the record is left
    writeFileSync(join(user, '$IFFFFFF.jpg'), 'broken')
    expect(await findInRecycleBin(bin, 'd:\\fotoğraflar\\img_1.JPG', 20, 2_100_000)).toEqual(wanted)
    expect(await findInRecycleBin(bin, photo, 99, 2_000_000)).toBeNull()
    expect(await findInRecycleBin(join(root, 'none'), photo, 20, 0)).toBeNull()
  })

  // Neither root nor Windows is stopped by permission bits.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a Trash it may not list', async () => {
    put('locked', 'x.jpg', 1)
    chmodSync(join(root, 'locked'), 0o000)
    expect(await findInTrash([join(root, 'locked')], 'x.jpg', 1, 0)).toEqual({ error: 'access', dir: join(root, 'locked') })
    put('ok', 'x.jpg', 1)
    expect(await findInTrash([join(root, 'locked'), join(root, 'ok')], 'x.jpg', 1, 0)).toEqual({ path: join(root, 'ok', 'x.jpg') })
  })
})
