import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import * as T from '../src/core/tags/model'
import * as A from '../src/core/tags/albums'
import { importKeywords, planKeywords } from '../src/core/tags/keywords'
import { handlers, init as initTags } from '../src/core/features/tags'
import type { MetadataRecord } from '../src/media/metadata'
import { undo, redo } from '../src/core/undo'
import { ensureTagPath, assignTags, createAlbum, createAlbumFolder, addToAlbum } from '../src/core/tags-api'

/** Tag closure maintenance, keyword import mapping, albums, and the organize handlers (undo included). */

const APP = join(__dirname, '..')

function catalog(): Sql {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(['0001_init.sql', '0005_organize.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))
  migrate(db, loadMigrations(files))
  return new Sql(db)
}

let db: Database.Database
let seq = 0
function photo(): number {
  return Number(
    db
      .prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local) VALUES (?, 'image', 'jpg', 0, 0, ?)`)
      .run(`u${++seq}`, Date.UTC(2025, 4, 3, 10)).lastInsertRowid
  )
}
const ctx = { signal: new AbortController().signal }
const path = (id: number) => T.getTag(db, id)!.path
const tagCount = (id: number) => T.getTag(db, id)!.photo_count
const userRev = (id: number) => (db.prepare('SELECT user_rev FROM photos WHERE id = ?').get(id) as { user_rev: number }).user_rev
const tagsOf = (photoId: number) =>
  db.prepare(`SELECT t.path, pt.status, pt.source FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = ? ORDER BY t.path`).all(photoId) as {
    path: string
    status: string
    source: string
  }[]

/** Recompute the closure from parent pointers and compare with the stored table; also check paths. */
function assertClosure(): void {
  const tags = db.prepare('SELECT id, parent_id, name, path FROM tags').all() as { id: number; parent_id: number | null; name: string; path: string }[]
  const byId = new Map(tags.map((t) => [t.id, t]))
  const expected: string[] = []
  for (const t of tags) {
    let cur: (typeof tags)[number] | undefined = t
    let depth = 0
    const names: string[] = []
    while (cur) {
      expected.push(`${cur.id}>${t.id}@${depth}`)
      names.unshift(cur.name)
      cur = cur.parent_id === null ? undefined : byId.get(cur.parent_id)
      depth++
    }
    expect(t.path).toBe(names.join('|'))
  }
  const actual = (db.prepare('SELECT ancestor_id a, descendant_id d, depth FROM tag_closure').all() as { a: number; d: number; depth: number }[]).map(
    (r) => `${r.a}>${r.d}@${r.depth}`
  )
  expect(actual.sort()).toEqual(expected.sort())
  // photo_count matches accepted assignments.
  const bad = db
    .prepare(`SELECT id FROM tags t WHERE photo_count <> (SELECT count(*) FROM photo_tags pt WHERE pt.tag_id = t.id AND pt.status = 'accepted')`)
    .all()
  expect(bad).toEqual([])
}

beforeEach(() => {
  core.sql = catalog()
  db = core.sql.db
})

describe('tag model', () => {
  it('creates default categories once with closure rows', () => {
    const cats = db.prepare(`SELECT name FROM tags WHERE kind = 'category' ORDER BY name`).all() as { name: string }[]
    expect(cats.map((c) => c.name)).toEqual(['Animals', 'Architecture', 'Documents', 'Events', 'Family', 'Food', 'Landscape', 'Vacation'])
    assertClosure()
  })

  it('ensureTagPath is idempotent and case-insensitive per level', () => {
    const rome = T.ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    expect(T.ensureTagPath(db, ['places', 'ITALY', 'rome'])).toBe(rome)
    expect(path(rome)).toBe('Places|Italy|Rome')
    expect(T.splitPath('Places > Italy|Rome')).toEqual(['Places', 'Italy', 'Rome'])
    expect(() => T.ensureTagPath(db, ['  '])).toThrow()
    assertClosure()
  })

  it('keeps closure and paths correct on rename and reparent', () => {
    const rome = T.ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    const italy = T.getTag(db, rome)!.parent_id!
    const trastevere = T.createTag(db, rome, 'Trastevere')
    T.renameTag(db, italy, 'Italia')
    expect(path(trastevere)).toBe('Places|Italia|Rome|Trastevere')
    const europe = T.ensureTagPath(db, ['Places', 'Europe'])
    T.moveTag(db, italy, europe)
    expect(path(trastevere)).toBe('Places|Europe|Italia|Rome|Trastevere')
    assertClosure()
    T.moveTag(db, italy, null)
    expect(path(rome)).toBe('Italia|Rome')
    assertClosure()
    expect(() => T.moveTag(db, italy, trastevere)).toThrow(/into itself/)
    const otherRome = T.createTag(db, null, 'Rome')
    expect(() => T.moveTag(db, otherRome, italy)).toThrow(/already exists/)
    expect(() => T.renameTag(db, otherRome, 'italia')).toThrow(/already exists/)
    assertClosure()
  })

  it('merges assignments, children (recursively) and synonyms', () => {
    const p1 = photo()
    const p2 = photo()
    const a = T.ensureTagPath(db, ['Trips', 'Italy'])
    const aRome = T.createTag(db, a, 'Rome')
    const aMilan = T.createTag(db, a, 'Milan')
    const b = T.ensureTagPath(db, ['Places', 'Italia'])
    const bRome = T.createTag(db, b, 'rome')
    T.assignTags(db, [p1], [a, aRome], 'user')
    T.assignTags(db, [p2], [aMilan, b], 'user')
    // A suggested row on the target is upgraded by an accepted source row.
    db.prepare(`INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?, ?, 'suggested', 'ai_local', 0.7, 0)`).run(p1, bRome)
    T.mergeTag(db, a, b)
    expect(T.getTag(db, a)).toBeUndefined()
    expect(T.getTag(db, aRome)).toBeUndefined() // merged into the existing "rome" child
    expect(path(aMilan)).toBe('Places|Italia|Milan')
    expect(tagsOf(p1)).toEqual([
      { path: 'Places|Italia', status: 'accepted', source: 'user' },
      { path: 'Places|Italia|rome', status: 'accepted', source: 'user' }
    ])
    expect(T.parseSynonyms(T.getTag(db, b)!.synonyms)).toEqual(['Italy'])
    expect(tagCount(b)).toBe(2)
    expect(() => T.mergeTag(db, b, aMilan)).toThrow(/own child/)
    assertClosure()
  })

  it('deletes subtrees and restores them from a snapshot with the same ids', () => {
    const p = photo()
    const rome = T.ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    const italy = T.getTag(db, rome)!.parent_id!
    T.assignTags(db, [p], [rome, italy], 'user')
    const snap = T.snapshotTags(db, [italy])
    T.deleteTag(db, italy)
    expect(T.getTag(db, rome)).toBeUndefined()
    expect(tagsOf(p)).toEqual([])
    T.restoreTags(db, snap)
    expect(path(rome)).toBe('Places|Italy|Rome')
    expect(tagsOf(p).map((t) => t.path)).toEqual(['Places|Italy', 'Places|Italy|Rome'])
    assertClosure()
  })

  it('remove turns AI-accepted rows into remembered rejections', () => {
    const p = photo()
    const t = T.createTag(db, null, 'Beach')
    db.prepare(`INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?, ?, 'accepted', 'ai_local', 0.9, 0)`).run(p, t)
    expect(T.unassignTags(db, [p], [t])).toBe(1)
    expect(tagsOf(p)).toEqual([{ path: 'Beach', status: 'rejected', source: 'ai_local' }])
    // The protection trigger still forbids AI from overwriting user rows.
    T.assignTags(db, [p], [t], 'user')
    expect(() => db.prepare(`UPDATE photo_tags SET source = 'ai_cloud' WHERE photo_id = ?`).run(p)).toThrow(/AI may not overwrite/)
  })
})

describe('keyword import', () => {
  it('maps hierarchical and flat keywords', () => {
    const plan = planKeywords(['Rome', 'Italy', 'Places', 'Sunset', 'sunset', ' '], ['Places|Italy|Rome', 'Places|Italy', 'People|Anna'])
    expect(plan.paths).toEqual([['Places', 'Italy', 'Rome'], ['People', 'Anna'], ['Sunset']])
  })

  it('assigns xmp rows without touching user rows; flat keywords resolve by name and synonym', () => {
    const p = photo()
    const vacation = T.getTag(db, (db.prepare(`SELECT id FROM tags WHERE name = 'Vacation'`).get() as { id: number }).id)!
    const sea = T.createTag(db, null, 'Sea')
    db.prepare(`UPDATE tags SET synonyms = '["Ocean"]' WHERE id = ?`).run(sea)
    const kept = T.createTag(db, null, 'Kept')
    T.assignTags(db, [p], [kept], 'user')
    const r = importKeywords(db, p, ['vacation', 'ocean', 'Kept', 'New Flat'], ['Places|Italy|Rome'], true)
    expect(r.added).toBe(4)
    expect(tagsOf(p)).toEqual([
      { path: 'Kept', status: 'accepted', source: 'user' },
      { path: 'New Flat', status: 'accepted', source: 'xmp' },
      { path: 'Places|Italy|Rome', status: 'accepted', source: 'xmp' },
      { path: 'Sea', status: 'accepted', source: 'xmp' },
      { path: vacation.path, status: 'accepted', source: 'xmp' }
    ])
    expect((db.prepare(`SELECT kind FROM tags WHERE name = 'New Flat'`).get() as { kind: string }).kind).toBe('imported')
    // Keyword removed in the sidecar → stale xmp row dropped; user row stays.
    const r2 = importKeywords(db, p, ['Kept'], ['Places|Italy|Rome'], true)
    expect(r2.removed).toBe(3)
    expect(tagsOf(p).map((t) => t.path)).toEqual(['Kept', 'Places|Italy|Rome'])
    assertClosure()
  })

  it('upgrades suggestions but keeps rejections', () => {
    const p = photo()
    const a = T.createTag(db, null, 'Dog')
    const b = T.createTag(db, null, 'Cat')
    db.prepare(
      `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?, ?, 'suggested', 'ai_local', 0.5, 0), (?, ?, 'rejected', 'ai_local', 0.5, 0)`
    ).run(p, a, p, b)
    importKeywords(db, p, ['Dog', 'Cat'], [], false)
    expect(tagsOf(p)).toEqual([
      { path: 'Cat', status: 'rejected', source: 'ai_local' },
      { path: 'Dog', status: 'accepted', source: 'xmp' }
    ])
  })
})

describe('albums', () => {
  it('appends in order, reorders with fractional positions, rejects cycles', () => {
    const ids = [photo(), photo(), photo(), photo()]
    const folder = A.createAlbum(db, 'Trips', null, 'folder')
    const album = A.createAlbum(db, 'Italy', folder)
    expect(() => A.createAlbum(db, 'x', album)).toThrow(/folders/)
    expect(() => A.addToAlbum(db, folder, ids)).toThrow(/not folders/)
    expect(A.addToAlbum(db, album, [ids[2], ids[0], ids[2]])).toBe(2)
    expect(A.addToAlbum(db, album, [ids[0], ids[1], ids[3]])).toBe(2)
    const order = () =>
      (db.prepare('SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY position').all(album) as { photo_id: number }[]).map((r) => r.photo_id)
    expect(order()).toEqual([ids[2], ids[0], ids[1], ids[3]])
    A.reorderAlbum(db, album, [ids[3], ids[1]], ids[2])
    expect(order()).toEqual([ids[3], ids[1], ids[2], ids[0]])
    A.reorderAlbum(db, album, [ids[3]], null)
    expect(order()).toEqual([ids[1], ids[2], ids[0], ids[3]])
    // Many moves into the same gap force a renumber but keep the order consistent.
    for (let i = 0; i < 80; i++) A.reorderAlbum(db, album, [i % 2 ? ids[0] : ids[2]], ids[1])
    expect(order().slice(2)).toEqual([ids[1], ids[3]])
    expect(A.getAlbum(db, album)!.cover_photo_id).toBe(ids[2])
    const sub = A.createAlbum(db, 'Sub', folder, 'folder')
    expect(() => A.moveAlbum(db, folder, sub)).toThrow(/into itself/)
    A.moveAlbum(db, album, null)
    expect(A.getAlbum(db, album)!.parent_id).toBeNull()
  })

  it('tags-api helpers work for the importer', () => {
    const p = photo()
    const leaf = ensureTagPath(['Imported', 'Lightroom', 'Keyword'], 'imported')
    assignTags([p, p], [leaf], 'import')
    assignTags([p], [leaf], 'import')
    expect(tagsOf(p)).toEqual([{ path: 'Imported|Lightroom|Keyword', status: 'accepted', source: 'import' }])
    const f = createAlbumFolder('Imported from Lightroom', null, 'lightroom:root')
    const a = createAlbum('Best', f, 'lightroom:12')
    addToAlbum(a, [p])
    expect(A.getAlbum(db, f)!.kind).toBe('folder')
    expect(A.getAlbum(db, a)!.source).toBe('lightroom:12')
  })
})

describe('organize handlers with undo', () => {
  it('apply / remove tags bump user_rev and undo cleanly', async () => {
    const p1 = photo()
    const p2 = photo()
    const r = await handlers['tags.apply']!({ sel: { include: [p1, p2] }, paths: ['Places > Italy'] }, ctx)
    expect(r.count).toBe(2)
    const italy = T.ensureTagPath(db, ['Places', 'Italy'])
    expect(tagCount(italy)).toBe(2)
    expect(userRev(p1)).toBe(1)
    await undo()
    expect(tagCount(italy)).toBe(0)
    expect(userRev(p1)).toBe(2)
    await redo()
    expect(tagCount(italy)).toBe(2)
    await handlers['tags.remove']!({ sel: { include: [p2] }, tagIds: [italy] }, ctx)
    expect(tagCount(italy)).toBe(1)
    await undo()
    expect(tagCount(italy)).toBe(2)
    assertClosure()
  })

  it('rename, move, merge, delete are undoable and keep the closure valid', async () => {
    const p = photo()
    const rome = T.ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    const italy = T.getTag(db, rome)!.parent_id!
    const trips = T.createTag(db, null, 'Trips')
    T.assignTags(db, [p], [rome], 'user')
    await handlers['tags.update']!({ id: italy, name: 'Italia' }, ctx)
    expect(path(rome)).toBe('Places|Italia|Rome')
    expect(userRev(p)).toBe(1) // sidecars need the new hierarchical path
    await handlers['tags.move']!({ id: italy, parentId: trips }, ctx)
    expect(path(rome)).toBe('Trips|Italia|Rome')
    await handlers['tags.merge']!({ sourceIds: [trips], targetId: T.ensureTagPath(db, ['Places']) }, ctx)
    expect(path(rome)).toBe('Places|Italia|Rome')
    assertClosure()
    const del = await handlers['tags.delete']!({ ids: [italy] }, ctx)
    expect(del).toEqual({ deleted: 2, photos: 1 })
    expect(tagsOf(p)).toEqual([])
    await undo() // delete
    expect(tagsOf(p).map((t) => t.path)).toEqual(['Places|Italia|Rome'])
    await undo() // merge
    expect(path(rome)).toBe('Trips|Italia|Rome')
    expect(T.getTag(db, trips)).toBeDefined()
    await undo() // move
    await undo() // rename
    expect(path(rome)).toBe('Places|Italy|Rome')
    assertClosure()
    await redo()
    expect(path(rome)).toBe('Places|Italia|Rome')
    assertClosure()
  })

  it('reviews AI suggestions with a confidence floor', async () => {
    const p = photo()
    const a = T.createTag(db, null, 'Dog')
    const b = T.createTag(db, null, 'Cat')
    db.prepare(
      `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, created_at) VALUES (?, ?, 'suggested', 'ai_local', 0.92, 0), (?, ?, 'suggested', 'ai_local', 0.4, 0)`
    ).run(p, a, p, b)
    const r = await handlers['tags.review']!({ sel: { include: [p] }, action: 'accept', minConfidence: 0.8 }, ctx)
    expect(r.count).toBe(1)
    await handlers['tags.review']!({ sel: { include: [p] }, action: 'reject' }, ctx)
    expect(tagsOf(p)).toEqual([
      { path: 'Cat', status: 'rejected', source: 'ai_local' },
      { path: 'Dog', status: 'accepted', source: 'ai_local' }
    ])
    await undo()
    expect(tagsOf(p)[0].status).toBe('suggested')
  })

  it('albums create/add/remove/delete with undo', async () => {
    const ids = [photo(), photo(), photo()]
    const a = await handlers['albums.create']!({ name: 'Best', kind: 'album', sel: { include: [ids[0]] } }, ctx)
    expect(a.count).toBe(1)
    await handlers['albums.add']!({ albumId: a.id, sel: { include: ids } }, ctx)
    const count = () => (db.prepare('SELECT count(*) n FROM album_photos WHERE album_id = ?').get(a.id) as { n: number }).n
    expect(count()).toBe(3)
    await handlers['albums.removePhotos']!({ albumId: a.id, sel: { include: [ids[1]] } }, ctx)
    expect(count()).toBe(2)
    await undo()
    expect(count()).toBe(3)
    await handlers['albums.delete']!({ id: a.id }, ctx)
    expect(A.getAlbum(db, a.id)).toBeUndefined()
    await undo()
    expect(count()).toBe(3)
  })

  it('smart albums save, count and round-trip the current search', async () => {
    const ids = [photo(), photo()]
    db.prepare('UPDATE photos SET rating = 5 WHERE id = ?').run(ids[0])
    const s = await handlers['smart.save']!({ name: 'Best', rule: { op: 'and', rules: [{ field: 'rating', cmp: '>=', value: 4 }] } }, ctx)
    expect(s.count).toBe(1)
    const dup = await handlers['smart.duplicate']!({ id: s.id }, ctx)
    expect(dup.name).toBe('Best copy')
    const q = await handlers['smart.fromQuery']!({ spec: { source: { kind: 'smart', id: s.id }, text: 'tag:vacation year:2025' } }, ctx)
    expect(q.rule).toEqual({
      op: 'and',
      rules: [
        { op: 'and', rules: [{ field: 'rating', cmp: '>=', value: 4 }] },
        { field: 'tag', cmp: 'has', value: 'vacation' },
        { field: 'taken', cmp: 'year', value: 2025 }
      ]
    })
    const sem = await handlers['smart.fromQuery']!({ spec: { source: { kind: 'semantic', text: 'beach' } } }, ctx)
    expect(sem.note).toMatch(/cannot be expressed/)
    await handlers['smart.delete']!({ id: s.id }, ctx)
    await undo()
    expect((await handlers['smart.get']!({ id: s.id }, ctx)).name).toBe('Best')
  })

  it('shifts and sets dates (taken_source user) with undo', async () => {
    const p = photo()
    const before = Date.UTC(2025, 4, 3, 10)
    await handlers['organize.shiftDate']!({ sel: { include: [p] }, deltaMinutes: -(24 * 60 + 90) }, ctx)
    const row = () => db.prepare('SELECT taken_local t, taken_source s FROM photos WHERE id = ?').get(p) as { t: number; s: string }
    expect(row()).toEqual({ t: before - (24 * 60 + 90) * 60000, s: 'user' })
    await undo()
    expect(row().t).toBe(before)
    await handlers['organize.shiftDate']!({ sel: { include: [p] }, setLocal: Date.UTC(2020, 0, 1) }, ctx)
    expect(row()).toEqual({ t: Date.UTC(2020, 0, 1), s: 'user' })
  })

  it('searches by name, path and synonym', async () => {
    const rome = T.ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    db.prepare(`UPDATE tags SET synonyms = '["Roma"]' WHERE id = ?`).run(rome)
    const names = async (text: string) => (await handlers['tags.search']!({ text }, ctx)).map((t) => t.path)
    expect(await names('rom')).toEqual(['Places|Italy|Rome'])
    expect(await names('roma')).toEqual(['Places|Italy|Rome'])
    expect((await names('italy > ro'))[0]).toBe('Places|Italy|Rome')
    expect(await names('fam')).toEqual(['Family'])
  })

  it('imports keywords on metadata.written only while the catalog has no unsynced edits', async () => {
    initTags()
    const p = photo()
    const record = (keywords: string[], hierarchical: string[]) => ({ keywords, hierarchical }) as MetadataRecord // only the keyword fields are read
    await core.hooks.emit('metadata.written', { photoId: p, record: record(['Sunset'], ['Places|Italy']), first: true })
    expect(tagsOf(p).map((t) => t.path)).toEqual(['Places|Italy', 'Sunset'])
    // User edit not yet written to the sidecar: a stale sidecar must not resurrect/remove anything.
    db.prepare('UPDATE photos SET user_rev = 3, xmp_synced_rev = 2 WHERE id = ?').run(p)
    await core.hooks.emit('metadata.written', { photoId: p, record: record([], []), first: false })
    expect(tagsOf(p)).toHaveLength(2)
    db.prepare('UPDATE photos SET xmp_synced_rev = 3 WHERE id = ?').run(p)
    await core.hooks.emit('metadata.written', { photoId: p, record: record(['Sunset'], []), first: false })
    expect(tagsOf(p).map((t) => t.path)).toEqual(['Sunset'])
  })
})
