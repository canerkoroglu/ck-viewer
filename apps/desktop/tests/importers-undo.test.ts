import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import type { ImportOptions } from '@shared/contract/importers'
import { core } from '../src/core/ctx'
import { applyPlan, emptyRecord, parseRecord, revertApplied, serializeRecord } from '../src/core/importers/apply'
import type { ImportPlan } from '../src/core/importers/plan'
import { handlers } from '../src/core/features/importers'
import { undo } from '../src/core/undo'
import { LR_SCHEMA, buildSqlite, createCatalog, insert, registerPhotos, testSinks, type TestCatalog } from './importers-helpers'

const ALL: ImportOptions = { metadata: true, overwrite: false, keywords: true, collections: true, faces: true, location: true }
const noop = () => undefined
const ctx = { signal: new AbortController().signal }

/** LIB-14: the applied-import record survives a restart (stored as JSON in import_runs.applied_json). */
describe('applied import record persistence', () => {
  it('round-trips every field, including the touched set', () => {
    const rec = emptyRecord()
    rec.prevUser.push({ id: 7, rating: 2, color_label: 'red', flag: null, title: 'T', caption: null })
    rec.addedTags.push([7, 3])
    rec.createdTags.push({ id: 3, uuid: 'tag-3' })
    rec.createdAlbums.push({ id: 9, uuid: 'album-9' })
    rec.addedAlbumItems.push(['album-9', 7])
    rec.createdFaces.push({ id: 11, photo_id: 7, x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    rec.changedFaces.push({
      id: 12,
      photo_id: 7,
      x: 0.5,
      y: 0.5,
      w: 0.1,
      h: 0.1,
      person_id: null,
      assignment: 'none',
      imported_name: null,
      suggested_person_id: null,
      match_score: null
    })
    rec.createdPeople.push({ id: 4, uuid: 'person-4' })
    rec.touched.add(7).add(8)
    rec.stats.ratings = 1
    const back = parseRecord(serializeRecord(rec))
    expect(back).toEqual(rec)
    expect(back?.touched).toBeInstanceOf(Set)
  })

  it('treats a missing or unreadable record as nothing to undo', () => {
    expect(parseRecord(null)).toBeNull()
    expect(parseRecord('{"touched": [1')).toBeNull()
  })
})

let cat: TestCatalog
let lib: string
beforeEach(() => {
  cat = createCatalog()
  lib = mkdtempSync(join(tmpdir(), 'ck-imp-lib-'))
})
afterEach(() => {
  cat.cleanup()
  rmSync(lib, { recursive: true, force: true })
})

const count = (sql: string, ...params: unknown[]) => cat.db.prepare<unknown[], { n: number }>(sql).get(...params)!.n
const rating = (id: number) => cat.db.prepare<[number], { rating: number }>('SELECT rating FROM photos WHERE id = ?').get(id)!.rating
const now = Date.now()
const addPerson = (name: string) =>
  Number(
    cat.db.prepare(`INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES (?, ?, ?, 0, 0)`).run(randomUUID(), name, name.toLowerCase())
      .lastInsertRowid
  )
const addFace = (photo: number, x: number, person: number | null) =>
  Number(
    cat.db
      .prepare(
        `INSERT INTO faces(photo_id, x, y, w, h, source, person_id, assignment, created_at, updated_at) VALUES (?, ?, 0.1, 0.2, 0.2, 'detector', ?, ?, ?, ?)`
      )
      .run(photo, x, person, person ? 'confirmed' : 'none', now, now).lastInsertRowid
  )
const addAlbum = (name: string) =>
  Number(cat.db.prepare(`INSERT INTO albums(uuid, kind, name, created_at, updated_at) VALUES (?, 'album', ?, 0, 0)`).run(randomUUID(), name).lastInsertRowid)
const addTag = (name: string) =>
  Number(
    cat.db
      .prepare(`INSERT INTO tags(uuid, name, name_fold, path, kind, created_at) VALUES (?, ?, ?, ?, 'user', 0)`)
      .run(randomUUID(), name, name.toLowerCase(), name).lastInsertRowid
  )

describe('undo only touches what the import created or changed', () => {
  it('leaves rows that reuse a freed id alone after a face purge and album/tag deletes', async () => {
    const ids = registerPhotos(cat.db, [{ rel: 'a.jpg' }, { rel: 'b.jpg' }], lib)
    const A = ids.get('a.jpg')!
    const B = ids.get('b.jpg')!
    // An unnamed detector face on B that the import names (a "changed" face).
    const preB = addFace(B, 0.1, null)
    const image = (id: number, faceName: string) => ({
      id,
      rating: 3,
      label: null,
      flag: null,
      title: null,
      caption: null,
      keywords: [1],
      faces: [{ name: faceName, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, orientation: 1 }]
    })
    const plan = {
      catalog: {
        kind: 'lightroom',
        path: join(lib, 'Catalog.lrcat'),
        images: [],
        keywords: new Map([[1, { id: 1, parent: null, name: 'Space' }]]),
        collections: [{ id: 5, parent: null, name: 'Trip', kind: 'album', images: [10] }],
        notes: []
      },
      items: [
        { src: image(10, 'Alice'), photo: { id: A, orientation: 1 } },
        { src: image(11, 'Bob'), photo: { id: B, orientation: 1 } }
      ],
      preview: {}
    } as unknown as ImportPlan
    const { sinks } = testSinks(cat.db)
    const rec = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec, noop)
    expect(rec.createdFaces.map((f) => f.photo_id)).toEqual([A])
    expect(rec.changedFaces.map((f) => f.id)).toEqual([preB])
    expect(rec.createdPeople).toHaveLength(2)
    expect(rec.createdAlbums).toHaveLength(2) // library folder + album
    expect(rec.createdTags).toHaveLength(1)
    const saved = serializeRecord(rec)

    // "Delete all face data", then new detections and a new person reuse the freed ids.
    cat.db.exec('DELETE FROM faces; DELETE FROM people; DELETE FROM photo_people')
    const carol = addPerson('Carol')
    const newB = addFace(B, 0.6, carol)
    const newA = addFace(A, 0.6, carol)
    expect([newB, newA]).toEqual([preB, rec.createdFaces[0].id])
    expect(carol).toBe(rec.createdPeople[0].id)
    // The imported album folder, album and keyword are deleted; the user's new ones get the same ids.
    const space = rec.createdTags[0].id
    cat.db.exec('DELETE FROM album_photos; DELETE FROM albums')
    cat.db.prepare('DELETE FROM photo_tags WHERE tag_id = ?').run(space)
    cat.db.prepare('DELETE FROM tag_closure WHERE descendant_id = ?').run(space)
    cat.db.prepare('DELETE FROM tags WHERE id = ?').run(space)
    const mine = addAlbum('Mine')
    cat.db.prepare(`INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 1, 0)`).run(mine, A)
    const tag = addTag('Empty')
    expect(mine).toBe(rec.createdAlbums[0].id)
    expect(tag).toBe(rec.createdTags[0].id)

    const kept = await revertApplied(parseRecord(saved)!, sinks)
    expect(kept).toBe(7) // 1 created + 1 changed face, 2 people, 2 albums, 1 tag: none of them still there
    expect(rating(A)).toBe(0)
    expect(count('SELECT count(*) AS n FROM faces WHERE person_id = ? AND assignment = ?', carol, 'confirmed')).toBe(2)
    expect(count('SELECT count(*) AS n FROM people WHERE id = ?', carol)).toBe(1)
    expect(count('SELECT count(*) AS n FROM album_photos WHERE album_id = ? AND photo_id = ?', mine, A)).toBe(1)
    expect(count('SELECT count(*) AS n FROM tags WHERE id = ?', tag)).toBe(1)
  })

  it('treats bare-id records from older versions as not undoable for faces, albums, people and tags', async () => {
    const ids = registerPhotos(cat.db, [{ rel: 'a.jpg' }], lib)
    const A = ids.get('a.jpg')!
    const person = addPerson('Carol')
    const face = addFace(A, 0.1, person)
    const other = addFace(A, 0.5, null)
    const album = addAlbum('Mine')
    cat.db.prepare(`INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 1, 0)`).run(album, A)
    const tag = addTag('Empty')
    cat.db.prepare('UPDATE photos SET rating = 4 WHERE id = ?').run(A)
    const legacy = JSON.stringify({
      ...emptyRecord(),
      prevUser: [{ id: A, rating: 2, color_label: null, flag: null, title: null, caption: null }],
      createdTags: [tag],
      createdAlbums: [album],
      addedAlbumItems: [[album, A]],
      createdFaces: [face],
      changedFaces: [{ id: other, person_id: person, assignment: 'confirmed', imported_name: 'X', suggested_person_id: null, match_score: null }],
      createdPeople: [person],
      touched: [A]
    })
    const rec = parseRecord(legacy)!
    expect(rec.legacy).toBe(6)
    const { sinks } = testSinks(cat.db)
    expect(await revertApplied(rec, sinks)).toBe(6)
    expect(rating(A)).toBe(2) // the photo fields are still reverted
    expect(count('SELECT count(*) AS n FROM faces WHERE id IN (?, ?)', face, other)).toBe(2)
    expect(count('SELECT count(*) AS n FROM faces WHERE id = ? AND person_id IS NULL', other)).toBe(1)
    expect(count('SELECT count(*) AS n FROM people WHERE id = ?', person)).toBe(1)
    expect(count('SELECT count(*) AS n FROM album_photos WHERE album_id = ?', album)).toBe(1)
    expect(count('SELECT count(*) AS n FROM tags WHERE id = ?', tag)).toBe(1)
  })
})

describe('Edit › Undo of an import', () => {
  function pair(): [Endpoint, Endpoint] {
    let a: ((m: unknown) => void) | null = null
    let b: ((m: unknown) => void) | null = null
    return [
      { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
      { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
    ]
  }

  it('is refused while another import is running and works once it finished', async () => {
    mkdirSync(join(lib, 'a'))
    writeFileSync(join(lib, 'a', 'x.jpg'), 'jpeg')
    const ids = registerPhotos(cat.db, [{ rel: 'a/x.jpg' }], lib)
    const X = ids.get('a/x.jpg')!
    const lrcat = join(lib, 'Catalog.lrcat')
    buildSqlite(lrcat, LR_SCHEMA, (db) => {
      insert(db, 'AgLibraryRootFolder', { id_local: 1, absolutePath: `${lib}/`, name: 'library' })
      insert(db, 'AgLibraryFolder', { id_local: 10, pathFromRoot: 'a/', rootFolder: 1 })
      insert(db, 'AgLibraryFile', { id_local: 20, baseName: 'x', extension: 'jpg', folder: 10 })
      insert(db, 'Adobe_images', { id_local: 100, rootFile: 20, rating: 3, colorLabels: 'Red', pick: 0, orientation: 'AB' })
    }).close()
    const [coreEnd, mainEnd] = pair()
    // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
    new RpcPeer(mainEnd, { 'main.resolvePathToken': () => lrcat })
    core.main.set(new RpcPeer(coreEnd, {}))
    try {
      const apply = handlers['importers.apply']!
      const first = await apply({ kind: 'lightroom', pathToken: 'token-0001', options: ALL }, ctx)
      expect(rating(X)).toBe(3)
      // A second import (overwriting) is in progress when Edit › Undo of the first one arrives.
      const second = apply({ kind: 'lightroom', pathToken: 'token-0002', options: { ...ALL, overwrite: true } }, ctx)
      await expect(undo()).rejects.toMatchObject({ code: 'CONFLICT' })
      await second
      expect(rating(X)).toBe(3)
      expect((await handlers['importers.undo']!({ runId: first.id }, ctx)).status).toBe('undone')
      expect(rating(X)).toBe(0)
    } finally {
      core.main.clear()
    }
  })
})
