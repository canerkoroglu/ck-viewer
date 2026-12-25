import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse, relative } from 'node:path'
import type { ImportOptions } from '@shared/contract/importers'
import { readLightroom } from '../src/core/importers/lightroom'
import { readDigikam, parseRect, resolveAlbumRoot } from '../src/core/importers/digikam'
import { openSourceSnapshot } from '../src/core/importers/open'
import { buildPlan } from '../src/core/importers/plan'
import { applyPlan, emptyRecord, revertApplied } from '../src/core/importers/apply'
import { lrOrientation, reorientBox, type Box } from '../src/core/importers/model'
import { DK_SCHEMA, FIXTURES, LR_SCHEMA, buildSqlite, createCatalog, insert, registerPhotos, testSinks, type TestCatalog } from './importers-helpers'
import * as tagsApi from '../src/core/tags-api'
import { refreshFaceCounts, seedNamedFaces } from '../src/core/faces/seed'

const ALL: ImportOptions = { metadata: true, overwrite: false, keywords: true, collections: true, faces: true, location: true }
const noop = () => undefined
const close = (a: Box, b: Box) => {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(a[k]).toBeCloseTo(b[k], 6)
}
const T_C = Date.UTC(2024, 9, 12, 9, 30, 15)
const T_FLAT = Date.UTC(2023, 11, 1, 12, 0, 0)

let work: string
let cat: TestCatalog
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'ck-imp-src-'))
  cat = createCatalog()
})
afterEach(() => {
  cat.cleanup()
  rmSync(work, { recursive: true, force: true })
})

describe('orientation transforms', () => {
  it('maps Lightroom orientation strings to EXIF codes', () => {
    expect(['AB', 'BA', 'CD', 'DC', 'AD', 'BC', 'CB', 'DA'].map(lrOrientation)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(lrOrientation(null)).toBe(1)
  })
  it('round-trips boxes through every orientation and rotates 90° CW for 6', () => {
    const b = { x: 0.1, y: 0.2, w: 0.2, h: 0.3 }
    for (let o = 1; o <= 8; o++) close(reorientBox(reorientBox(b, 1, o), o, 1), b)
    close(reorientBox(b, 1, 6), { x: 0.5, y: 0.1, w: 0.3, h: 0.2 })
    close(reorientBox(b, 1, 8), { x: 0.2, y: 0.7, w: 0.3, h: 0.2 })
    close(reorientBox(b, 1, 3), { x: 0.7, y: 0.5, w: 0.2, h: 0.3 })
    close(reorientBox(b, 6, 6), b)
  })
})

function lightroomCatalog(path: string, wal = false) {
  return buildSqlite(
    path,
    LR_SCHEMA,
    (db) => {
      insert(db, 'AgLibraryRootFolder', { id_local: 1, absolutePath: `${FIXTURES}/`, name: 'library' })
      insert(db, 'AgLibraryRootFolder', { id_local: 2, absolutePath: '/Volumes/OldDisk/Pictures/', name: 'old' })
      insert(db, 'AgLibraryFolder', { id_local: 10, pathFromRoot: 'trip-italy/', rootFolder: 1 })
      insert(db, 'AgLibraryFolder', { id_local: 11, pathFromRoot: 'home/', rootFolder: 1 })
      insert(db, 'AgLibraryFolder', { id_local: 12, pathFromRoot: 'japan/', rootFolder: 2 })
      insert(db, 'AgLibraryFolder', { id_local: 13, pathFromRoot: 'misc/', rootFolder: 2 })
      insert(db, 'AgLibraryFolder', { id_local: 14, pathFromRoot: '', rootFolder: 2 })
      const files: [number, string, string, number][] = [
        [20, 'STS067-S-002', 'jpg', 10],
        [21, 'S73-33208', 'jpg', 11],
        [22, 'sts064-30-006', 'jpg', 12],
        [23, 'missing', 'jpg', 14],
        [24, 'flat', 'png', 13],
        [25, 'STS058-16-008', 'jpg', 10]
      ]
      for (const [id, baseName, extension, folder] of files) insert(db, 'AgLibraryFile', { id_local: id, baseName, extension, folder })
      // A: rated/labelled/picked; B: conflicts with existing rating; C: moved library (name + capture time); D: virtual copy of A;
      // E: unmatched; F: contradicting capture time; G: unmapped label.
      insert(db, 'Adobe_images', { id_local: 100, rootFile: 20, rating: 4, colorLabels: 'Red', pick: 1, orientation: 'AB', captureTime: '2025-05-10T10:00:00' })
      insert(db, 'Adobe_images', { id_local: 101, rootFile: 21, rating: 2, colorLabels: 'Purple', pick: -1, orientation: 'BC' })
      insert(db, 'Adobe_images', {
        id_local: 102,
        rootFile: 22,
        rating: 0,
        colorLabels: '',
        pick: 0,
        orientation: 'AB',
        captureTime: '2024-10-12T09:30:15.37+09:00'
      })
      insert(db, 'Adobe_images', { id_local: 103, rootFile: 20, rating: 1, masterImage: 100, copyName: 'Copy 1' })
      insert(db, 'Adobe_images', { id_local: 104, rootFile: 23, rating: 5 })
      insert(db, 'Adobe_images', { id_local: 105, rootFile: 24, rating: 3, captureTime: '2023-12-02T12:00:00' })
      insert(db, 'Adobe_images', { id_local: 106, rootFile: 25, colorLabels: 'Review' })
      insert(db, 'AgLibraryIPTC', { id_local: 200, image: 100, caption: 'Crew portrait' })
      insert(db, 'Adobe_AdditionalMetadata', {
        id_local: 210,
        image: 100,
        xmp: '<x:xmpmeta><rdf:RDF><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Mission &amp; crew</rdf:li></rdf:Alt></dc:title></rdf:RDF></x:xmpmeta>'
      })
      // Keywords: NULL-named root, Places > Europe > Italy, Space, person keyword Alice under People.
      insert(db, 'AgLibraryKeyword', { id_local: 300, name: null, parent: null })
      insert(db, 'AgLibraryKeyword', { id_local: 301, name: 'Places', parent: 300 })
      insert(db, 'AgLibraryKeyword', { id_local: 302, name: 'Europe', parent: 301 })
      insert(db, 'AgLibraryKeyword', { id_local: 303, name: 'Italy', parent: 302 })
      insert(db, 'AgLibraryKeyword', { id_local: 304, name: 'Space', parent: 300 })
      insert(db, 'AgLibraryKeyword', { id_local: 305, name: 'People', parent: 300 })
      insert(db, 'AgLibraryKeyword', { id_local: 306, name: 'Alice', parent: 305, keywordType: 'person' })
      insert(db, 'AgLibraryKeyword', { id_local: 307, name: 'Bob', parent: 305, keywordType: 'person' })
      for (const [id, image, tag] of [
        [400, 100, 303],
        [401, 100, 304],
        [402, 100, 306],
        [403, 102, 304]
      ])
        insert(db, 'AgLibraryKeywordImage', { id_local: id, image, tag })
      // Collections: Trips (set) > Italy 2025 (C first, then A); a smart collection; an album with only unmatched E; quick collection.
      insert(db, 'AgLibraryCollection', { id_local: 500, creationId: 'com.adobe.ag.library.group', name: 'Trips', parent: null, systemOnly: 0 })
      insert(db, 'AgLibraryCollection', { id_local: 501, creationId: 'com.adobe.ag.library.collection', name: 'Italy 2025', parent: 500, systemOnly: 0 })
      insert(db, 'AgLibraryCollection', { id_local: 502, creationId: 'com.adobe.ag.library.smart_collection', name: 'Five stars', parent: null, systemOnly: 0 })
      insert(db, 'AgLibraryCollection', { id_local: 503, creationId: 'com.adobe.ag.library.collection', name: 'Lost', parent: null, systemOnly: 0 })
      insert(db, 'AgLibraryCollection', { id_local: 504, creationId: 'com.adobe.ag.library.collection', name: 'quick collection', parent: null, systemOnly: 1 })
      insert(db, 'AgLibraryCollectionImage', { id_local: 600, collection: 501, image: 100, positionInCollection: 2 })
      insert(db, 'AgLibraryCollectionImage', { id_local: 601, collection: 501, image: 102, positionInCollection: 1 })
      insert(db, 'AgLibraryCollectionImage', { id_local: 602, collection: 503, image: 104, positionInCollection: 1 })
      insert(db, 'AgLibraryCollectionImage', { id_local: 603, collection: 504, image: 101, positionInCollection: 1 })
      // Faces: A Alice (upright), B Bob (LR display BC = catalog orientation 6), C Bob in upright LR space but catalog says 6,
      // plus an unnamed face and a rejected suggestion.
      const face = (id: number, image: number, tl: [number, number], br: [number, number]) =>
        insert(db, 'AgLibraryFace', { id_local: id, image, tl_x: tl[0], tl_y: tl[1], br_x: br[0], br_y: br[1] })
      face(700, 100, [0.1, 0.2], [0.3, 0.5])
      face(701, 101, [0.4, 0.4], [0.6, 0.7])
      face(702, 102, [0.1, 0.2], [0.3, 0.5])
      face(703, 100, [0.6, 0.1], [0.8, 0.3])
      insert(db, 'AgLibraryKeywordFace', { id_local: 800, face: 700, tag: 306, userPick: 1 })
      insert(db, 'AgLibraryKeywordFace', { id_local: 801, face: 701, tag: 307, userPick: 1 })
      insert(db, 'AgLibraryKeywordFace', { id_local: 802, face: 702, tag: 307, userPick: 1 })
      insert(db, 'AgLibraryKeywordFace', { id_local: 803, face: 703, tag: 307, userReject: 1 })
    },
    wal
  )
}

function libraryForLightroom() {
  return registerPhotos(cat.db, [
    { rel: 'trip-italy/STS067-S-002.jpg' },
    { rel: 'home/S73-33208.jpg', orientation: 6, rating: 5 },
    { rel: 'trip-japan/sts064-30-006.jpg', orientation: 6, taken: T_C },
    { rel: 'misc/flat.png', taken: T_FLAT },
    { rel: 'trip-italy/STS058-16-008.jpg' }
  ])
}

const photo = (id: number) =>
  cat.db.prepare(`SELECT rating, color_label, flag, title, caption, user_rev FROM photos WHERE id = ?`).get(id) as {
    rating: number
    color_label: string | null
    flag: string | null
    title: string | null
    caption: string | null
    user_rev: number
  }
const tagsOf = (id: number) =>
  (cat.db.prepare(`SELECT t.path FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = ? ORDER BY t.path`).all(id) as { path: string }[]).map(
    (r) => r.path
  )
const facesOf = (id: number) =>
  cat.db
    .prepare(`SELECT f.x, f.y, f.w, f.h, p.name FROM faces f LEFT JOIN people p ON p.id = f.person_id WHERE f.photo_id = ? ORDER BY f.id`)
    .all(id) as (Box & {
    name: string | null
  })[]
// The default tag categories (Family, Vacation, …) every new catalog starts with don't count as imported tags.
const count = (table: string) =>
  (cat.db.prepare(`SELECT count(*) AS n FROM ${table}${table === 'tags' ? ` WHERE kind <> 'category'` : ''}`).get() as { n: number }).n

describe('Lightroom importer', () => {
  it('reads a snapshot without touching the source, including un-checkpointed WAL data', () => {
    const path = join(work, 'Catalog.lrcat')
    const writer = lightroomCatalog(path, true)
    writer.pragma('wal_autocheckpoint = 0')
    insert(writer, 'AgLibraryIPTC', { id_local: 299, image: 101, caption: 'only in the WAL' })
    const hash = (p: string) => createHash('sha1').update(readFileSync(p)).digest('hex')
    const before = { main: hash(path), wal: hash(`${path}-wal`), mtime: statSync(path).mtimeMs }
    const src = openSourceSnapshot(path)
    try {
      const catalog = readLightroom(src.db, path)
      expect(catalog.images.find((i) => i.id === 101)?.caption).toBe('only in the WAL')
    } finally {
      src.close()
    }
    expect({ main: hash(path), wal: hash(`${path}-wal`), mtime: statSync(path).mtimeMs }).toEqual(before)
    writer.close()
  })

  it('previews, applies and undoes ratings, labels, picks, keywords, collections and faces', async () => {
    const path = join(work, 'Catalog.lrcat')
    lightroomCatalog(path).close()
    const ids = libraryForLightroom()
    const A = ids.get('trip-italy/STS067-S-002.jpg')!
    const B = ids.get('home/S73-33208.jpg')!
    const C = ids.get('trip-japan/sts064-30-006.jpg')!
    const G = ids.get('trip-italy/STS058-16-008.jpg')!

    const src = openSourceSnapshot(path)
    const catalog = readLightroom(src.db, path)
    src.close()
    expect(catalog.images).toHaveLength(6) // virtual copy skipped
    expect(catalog.notes.join(' ')).toMatch(/1 virtual copy skipped/)
    expect(catalog.notes.join(' ')).toMatch(/1 smart collection skipped/)

    const plan = buildPlan(catalog, cat.db)
    const p = plan.preview
    expect(p.matched).toBe(4)
    expect(p.matchedByPath).toBe(3)
    expect(p.matchedByName).toBe(1)
    expect(p.unmatched).toBe(2)
    expect(p.unmatchedPaths.sort()).toEqual(['/Volumes/OldDisk/Pictures/misc/flat.png', '/Volumes/OldDisk/Pictures/missing.jpg'])
    expect(p.ratings).toEqual({ fill: 1, conflict: 1 })
    expect(p.labels).toEqual({ fill: 2, conflict: 0 })
    expect(p.flags).toEqual({ fill: 2, conflict: 0 })
    expect(p.text).toEqual({ fill: 2, conflict: 0 })
    expect(p.keywords).toBe(2)
    expect(p.keywordAssignments).toBe(3)
    expect(p.collections).toBe(1)
    expect(p.collectionItems).toBe(2)
    expect(p.faces).toBe(3)
    expect(p.people).toBe(2)
    expect(p.unmappedLabels).toEqual({ Review: 1 })

    const { sinks, log } = testSinks(cat.db)
    const revBefore = photo(A).user_rev
    const rec = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec, noop)

    expect(photo(A)).toMatchObject({ rating: 4, color_label: 'red', flag: 'pick', caption: 'Crew portrait', title: 'Mission & crew' })
    expect(photo(A).user_rev).toBeGreaterThan(revBefore)
    expect(photo(B)).toMatchObject({ rating: 5, color_label: 'purple', flag: 'reject' }) // existing 5★ kept without overwrite
    expect(photo(G).color_label).toBeNull()
    expect(tagsOf(A)).toEqual(['Places|Europe|Italy', 'Space'])
    expect(tagsOf(C)).toEqual(['Space'])
    expect(log.tagPaths.map((s) => s.join('/')).sort()).toEqual(['Places/Europe/Italy', 'Space'])
    expect((cat.db.prepare(`SELECT kind FROM tags WHERE name = 'Italy'`).get() as { kind: string }).kind).toBe('imported')
    expect(cat.db.prepare(`SELECT 1 FROM tags WHERE name IN ('Alice', 'Bob', 'People')`).all()).toHaveLength(0)

    const albums = cat.db.prepare(`SELECT id, parent_id, kind, name FROM albums ORDER BY id`).all() as {
      id: number
      parent_id: number | null
      kind: string
      name: string
    }[]
    expect(albums.map((a) => [a.kind, a.name])).toEqual([
      ['folder', 'Imported from Lightroom'],
      ['folder', 'Trips'],
      ['album', 'Italy 2025']
    ])
    expect(albums[1].parent_id).toBe(albums[0].id)
    expect(albums[2].parent_id).toBe(albums[1].id)
    expect(
      (cat.db.prepare(`SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY position`).all(albums[2].id) as { photo_id: number }[]).map(
        (r) => r.photo_id
      )
    ).toEqual([C, A])

    const fa = facesOf(A)
    expect(fa).toHaveLength(1) // rejected suggestion skipped
    expect(fa[0].name).toBe('Alice')
    close(fa[0], { x: 0.1, y: 0.2, w: 0.2, h: 0.3 })
    close(facesOf(B)[0], { x: 0.4, y: 0.4, w: 0.2, h: 0.3 }) // same orientation on both sides: unchanged
    close(facesOf(C)[0], { x: 0.5, y: 0.1, w: 0.3, h: 0.2 }) // LR upright → catalog orientation 6
    expect(facesOf(C)[0].name).toBe('Bob')
    expect(rec.stats).toMatchObject({
      ratings: 1,
      labels: 2,
      flags: 2,
      text: 2,
      tagsCreated: 4,
      tagsAssigned: 3,
      albumsCreated: 3,
      albumItems: 2,
      faces: 3,
      peopleCreated: 2
    })

    // Re-applying is idempotent: albums reused by source, no duplicate tags/faces.
    const rec2 = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec2, noop)
    expect(count('albums')).toBe(3)
    expect(count('faces')).toBe(3)
    expect(rec2.stats).toMatchObject({ tagsCreated: 0, tagsAssigned: 0, albumsCreated: 0, albumItems: 0, faces: 0, ratings: 0 })
    await revertApplied(rec2, sinks)

    await revertApplied(rec, sinks)
    expect(photo(A)).toMatchObject({ rating: 0, color_label: null, flag: null, caption: null, title: null })
    expect(photo(B)).toMatchObject({ rating: 5, color_label: null, flag: null })
    expect(count('photo_tags')).toBe(0)
    expect(count('tags')).toBe(0)
    expect(count('albums')).toBe(0)
    expect(count('faces')).toBe(0)
    expect(count('people')).toBe(0)
    expect(count('photo_people')).toBe(0)
  })

  it('overwrites existing values only when asked', async () => {
    const path = join(work, 'Catalog.lrcat')
    lightroomCatalog(path).close()
    const ids = libraryForLightroom()
    const B = ids.get('home/S73-33208.jpg')!
    const src = openSourceSnapshot(path)
    const plan = buildPlan(readLightroom(src.db, path), cat.db)
    src.close()
    const { sinks } = testSinks(cat.db)
    const rec = emptyRecord()
    await applyPlan(plan, { ...ALL, overwrite: true, keywords: false, collections: false, faces: false }, sinks, rec, noop)
    expect(photo(B).rating).toBe(2)
    expect(count('tags') + count('albums') + count('faces')).toBe(0)
    await revertApplied(rec, sinks)
    expect(photo(B).rating).toBe(5)
  })

  it('rejects files that are not Lightroom catalogs', () => {
    const path = join(work, 'other.db')
    buildSqlite(path, DK_SCHEMA, noop).close()
    const src = openSourceSnapshot(path)
    try {
      expect(() => readLightroom(src.db, path)).toThrow(/Not a Lightroom/)
    } finally {
      src.close()
    }
  })
})

function digikamDb(path: string) {
  buildSqlite(path, DK_SCHEMA, (db) => {
    insert(db, 'AlbumRoots', { id: 1, label: 'Pictures', status: 0, type: 1, identifier: `volumeid:?path=${encodeURIComponent(FIXTURES)}`, specificPath: '/' })
    insert(db, 'Albums', { id: 1, albumRoot: 1, relativePath: '/trip-italy' })
    insert(db, 'Albums', { id: 2, albumRoot: 1, relativePath: '/home' })
    const sizeOf = (rel: string) => statSync(join(FIXTURES, rel)).size
    insert(db, 'Images', { id: 1, album: 1, name: 'STS070-S-002.jpg', status: 1, category: 1, fileSize: sizeOf('trip-italy/STS070-S-002.jpg') })
    insert(db, 'Images', { id: 2, album: 2, name: 'sts062-16-004.jpg', status: 1, category: 1, fileSize: sizeOf('home/sts062-16-004.jpg') })
    insert(db, 'Images', { id: 3, album: 1, name: 'STS067-S-002.jpg', status: 3, category: 1 }) // trashed
    insert(db, 'ImageInformation', { imageid: 1, rating: 3, orientation: 1, width: 1000, height: 800, creationDate: '2025-05-11T08:00:00' })
    insert(db, 'ImageInformation', { imageid: 2, rating: -1, orientation: 6, width: 1000, height: 800 })
    insert(db, 'ImageInformation', { imageid: 3, rating: 5, orientation: 1, width: 1000, height: 800 })
    const tags: [number, number, string][] = [
      [1, 0, '_Digikam_Internal_Tags_'],
      [2, 1, 'Color Label Green'],
      [3, 1, 'Pick Label Accepted'],
      [4, 1, 'Color Label Orange'],
      [5, 1, 'Scanned for Faces'],
      [10, 0, 'People'],
      [11, 10, 'Carol'],
      [12, 10, 'Unknown'],
      [20, 0, 'Nature'],
      [21, 20, 'Trees']
    ]
    for (const [id, pid, name] of tags) insert(db, 'Tags', { id, pid, name })
    insert(db, 'TagProperties', { tagid: 11, property: 'person', value: 'Carol Smith' })
    insert(db, 'TagProperties', { tagid: 12, property: 'unknownPerson', value: null })
    insert(db, 'TagProperties', { tagid: 12, property: 'person', value: 'Unknown' })
    for (const [imageid, tagid] of [
      [1, 2],
      [1, 3],
      [1, 21],
      [1, 11],
      [1, 5],
      [2, 4],
      [2, 20],
      [2, 11],
      [2, 12],
      [3, 20]
    ])
      insert(db, 'ImageTags', { imageid, tagid })
    insert(db, 'ImageTagProperties', { imageid: 1, tagid: 11, property: 'tagRegion', value: '<rect x="100" y="200" width="300" height="400"/>' })
    // Image 2 is orientation 6: regions are in the aligned (800×1000) frame.
    insert(db, 'ImageTagProperties', { imageid: 2, tagid: 11, property: 'tagRegion', value: '<rect x="80" y="100" width="160" height="200"/>' })
    insert(db, 'ImageTagProperties', { imageid: 2, tagid: 12, property: 'tagRegion', value: '<rect x="400" y="500" width="100" height="100"/>' })
    insert(db, 'ImageTagProperties', { imageid: 2, tagid: 12, property: 'autodetectedFace', value: '<rect x="1" y="1" width="10" height="10"/>' })
    insert(db, 'ImageComments', { imageid: 1, type: 1, language: 'x-default', comment: 'Caption A' })
    insert(db, 'ImageComments', { imageid: 1, type: 3, language: 'x-default', comment: 'Title A' })
  }).close()
}

describe('digiKam importer', () => {
  it('parses tagRegion rects and resolves album roots', () => {
    expect(parseRect('<rect x="10" y="20" width="30" height="40"/>')).toEqual({ x: 10, y: 20, w: 30, h: 40 })
    expect(parseRect('<rect x="10" y="20" width="0" height="40"/>')).toBeNull()
    expect(resolveAlbumRoot(`volumeid:?path=${encodeURIComponent('/Users/me/Pictures')}`, '/')).toBe('/Users/me/Pictures')
    const disk = parse(work).root
    expect(resolveAlbumRoot('volumeid:?uuid=ABCD', relative(disk, work), ['/nonexistent', disk])).toBe(work)
    expect(resolveAlbumRoot('networkshareid:?mountpath=%2FVolumes%2Fshare', '/')).toBe('/Volumes/share')
  })

  it('imports ratings, internal-tag labels/picks, tag hierarchy, captions and person regions', async () => {
    const path = join(work, 'digikam4.db')
    digikamDb(path)
    const ids = registerPhotos(cat.db, [{ rel: 'trip-italy/STS070-S-002.jpg' }, { rel: 'home/sts062-16-004.jpg', orientation: 6, width: 800, height: 1000 }])
    const A = ids.get('trip-italy/STS070-S-002.jpg')!
    const B = ids.get('home/sts062-16-004.jpg')!
    const src = openSourceSnapshot(path)
    const catalog = readDigikam(src.db, path)
    src.close()
    expect(catalog.images).toHaveLength(2) // trashed image excluded
    expect(catalog.collections).toHaveLength(0)

    const plan = buildPlan(catalog, cat.db)
    expect(plan.preview).toMatchObject({ matched: 2, matchedByPath: 2, unmatched: 0, keywords: 2, keywordAssignments: 2, faces: 2, people: 1 })
    expect(plan.preview.unmappedLabels).toEqual({ orange: 1 })

    const { sinks } = testSinks(cat.db)
    const rec = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec, noop)
    expect(photo(A)).toMatchObject({ rating: 3, color_label: 'green', flag: 'pick', caption: 'Caption A', title: 'Title A' })
    expect(photo(B)).toMatchObject({ rating: 0, color_label: null, flag: null })
    expect(tagsOf(A)).toEqual(['Nature|Trees'])
    expect(tagsOf(B)).toEqual(['Nature'])
    expect(cat.db.prepare(`SELECT name FROM tags WHERE name IN ('People', 'Carol', 'Unknown', 'Scanned for Faces')`).all()).toHaveLength(0)
    const fa = facesOf(A)
    expect(fa.map((f) => f.name)).toEqual(['Carol Smith'])
    close(fa[0], { x: 0.1, y: 0.25, w: 0.3, h: 0.5 })
    const fb = facesOf(B)
    expect(fb).toHaveLength(1) // Unknown person region skipped
    close(fb[0], { x: 0.1, y: 0.1, w: 0.2, h: 0.2 })
    expect(count('people')).toBe(1)

    await revertApplied(rec, sinks)
    expect(photo(A)).toMatchObject({ rating: 0, color_label: null, flag: null, caption: null, title: null })
    expect(count('tags') + count('faces') + count('people') + count('photo_tags')).toBe(0)
  })

  it('falls back to name + size when the library moved', () => {
    const path = join(work, 'digikam4.db')
    digikamDb(path)
    const moved = mkdtempSync(join(tmpdir(), 'ck-imp-moved-'))
    try {
      // Same file names, different root; sizes recorded from the real fixture files match the digiKam fileSize.
      const ids = registerPhotos(cat.db, [{ rel: 'trip-italy/STS070-S-002.jpg' }, { rel: 'home/sts062-16-004.jpg' }])
      cat.db.prepare(`UPDATE roots SET current_path = ?`).run(moved)
      const src = openSourceSnapshot(path)
      const plan = buildPlan(readDigikam(src.db, path), cat.db)
      src.close()
      expect(plan.preview).toMatchObject({ matched: 2, matchedByPath: 0, matchedByName: 2 })
      expect(plan.items.map((i) => i.photo.id).sort()).toEqual([...ids.values()].sort())
      cat.db.prepare(`UPDATE files SET size = size + 1`).run()
      expect(buildPlan(plan.catalog, cat.db).preview).toMatchObject({ matched: 0, unmatched: 2 })
    } finally {
      rmSync(moved, { recursive: true, force: true })
    }
  })
})

describe('with the real organize / faces APIs', () => {
  it('applies and fully reverts a Lightroom import through tags-api and seedNamedFaces', async () => {
    cat.cleanup()
    cat = createCatalog()
    const sinks = { ...tagsApi, seedNamedFaces, refreshFaceCounts }
    const path = join(work, 'Catalog.lrcat')
    lightroomCatalog(path).close()
    const ids = libraryForLightroom()
    const A = ids.get('trip-italy/STS067-S-002.jpg')!
    const C = ids.get('trip-japan/sts064-30-006.jpg')!
    const src = openSourceSnapshot(path)
    const plan = buildPlan(readLightroom(src.db, path), cat.db)
    src.close()
    const rec = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec, noop)
    expect(photo(A)).toMatchObject({ rating: 4, color_label: 'red', flag: 'pick' })
    expect(tagsOf(A)).toEqual(['Places|Europe|Italy', 'Space'])
    expect(facesOf(A).map((f) => f.name)).toEqual(['Alice'])
    expect(facesOf(C).map((f) => f.name)).toEqual(['Bob'])
    close(facesOf(C)[0], { x: 0.5, y: 0.1, w: 0.3, h: 0.2 })
    const album = cat.db.prepare(`SELECT id FROM albums WHERE name = 'Italy 2025' AND kind = 'album'`).get() as { id: number }
    expect(
      (cat.db.prepare(`SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY position`).all(album.id) as { photo_id: number }[]).map((r) => r.photo_id)
    ).toEqual([C, A])
    await revertApplied(rec, sinks)
    expect(photo(A)).toMatchObject({ rating: 0, color_label: null, flag: null })
    expect(count('photo_tags') + count('albums') + count('faces') + count('people')).toBe(0)
    expect(cat.db.prepare(`SELECT 1 FROM tags WHERE name IN ('Places', 'Europe', 'Italy', 'Space')`).all()).toHaveLength(0)
  })
})
