import Database from 'better-sqlite3'
import type { Database as DB } from 'better-sqlite3'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ImportOptions } from '@shared/contract/importers'
import { RpcError } from '@shared/rpc'
import { originalsDirOf, photosDatabaseOf, photosFaceBox, readApplePhotos } from '../src/core/importers/applephotos'
import { openSourceSnapshot } from '../src/core/importers/open'
import { buildPlan } from '../src/core/importers/plan'
import { applyPlan, emptyRecord, revertApplied } from '../src/core/importers/apply'
import { insideLibraryBundle, libraryBundleOf, readOnlyRootAt } from '../src/core/protected'
import { paths } from '../src/core/assets/files'
import { previewRename } from '../src/core/fileops/rename'
import { core } from '../src/core/ctx'
import { loadLegacyMigrations, loadMigrations, migrate, Sql } from '../src/core/db'
import { buildSqlite, createCatalog, insert, registerPhotos, testSinks, type TestCatalog } from './importers-helpers'

/** Apple Photos importer: synthetic Photos.sqlite (Photos 5 `ZGENERICASSET` and Photos 8+ `ZASSET` shapes) + bundle protection. */

const ALL: ImportOptions = { metadata: true, overwrite: false, keywords: true, collections: true, faces: true, location: true }
const noop = () => undefined
const CREATED = 700_000_000 // Core Data seconds (2023-03-07T20:26:40Z)
const TZ = 3600

interface Variant {
  name: string
  asset: string
  /** Z_PRIMARYKEY rows (none: join tables are found by shape). */
  entities: [number, string][]
  keywordJoin: { table: string; a: string; b: string }
  albumJoin: { table: string; a: string; b: string; order: string }
  facePerson: string
  faceAsset: string
  adjustments: string
  /** ZADDITIONALASSETATTRIBUTES.ZASSETDESCRIPTION (else only ZASSETDESCRIPTION.ZASSETATTRIBUTES links them). */
  descForward: boolean
}

const VARIANTS: Variant[] = [
  {
    name: 'Photos 8+ (ZASSET, Z_PRIMARYKEY, ZPERSONFORFACE)',
    asset: 'ZASSET',
    entities: [
      [1, 'AdditionalAssetAttributes'],
      [3, 'Asset'],
      [28, 'Album'],
      [40, 'Keyword']
    ],
    keywordJoin: { table: 'Z_1KEYWORDS', a: 'Z_1ASSETATTRIBUTES', b: 'Z_40KEYWORDS' },
    albumJoin: { table: 'Z_28ASSETS', a: 'Z_28ALBUMS', b: 'Z_3ASSETS', order: 'Z_FOK_3ASSETS' },
    facePerson: 'ZPERSONFORFACE',
    faceAsset: 'ZASSETFORFACE',
    adjustments: 'ZADJUSTMENTSSTATE',
    descForward: true
  },
  {
    name: 'Photos 5 (ZGENERICASSET, join tables found by shape, ZPERSON)',
    asset: 'ZGENERICASSET',
    entities: [],
    keywordJoin: { table: 'Z_1KEYWORDS', a: 'Z_1ASSETATTRIBUTES', b: 'Z_37KEYWORDS' },
    albumJoin: { table: 'Z_26ASSETS', a: 'Z_26ALBUMS', b: 'Z_34ASSETS', order: 'Z_FOK_34ASSETS' },
    facePerson: 'ZPERSON',
    faceAsset: 'ZASSET',
    adjustments: 'ZHASADJUSTMENTS',
    descForward: false
  }
]

function photosDdl(v: Variant): string {
  return `
CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME VARCHAR, Z_SUPER INTEGER, Z_MAX INTEGER);
CREATE TABLE ${v.asset} (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZUUID VARCHAR, ZFILENAME VARCHAR, ZDIRECTORY VARCHAR, ZDATECREATED TIMESTAMP,
  ZFAVORITE INTEGER, ZHIDDEN INTEGER, ZTRASHEDSTATE INTEGER, ZLATITUDE FLOAT, ZLONGITUDE FLOAT, ZORIENTATION INTEGER, ZWIDTH INTEGER,
  ZHEIGHT INTEGER, ZSAVEDASSETTYPE INTEGER, ${v.adjustments} INTEGER, ZKIND INTEGER);
CREATE TABLE ZADDITIONALASSETATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET INTEGER, ZORIGINALFILENAME VARCHAR, ZTITLE VARCHAR,
  ZORIGINALFILESIZE INTEGER, ZORIGINALWIDTH INTEGER, ZORIGINALHEIGHT INTEGER, ZTIMEZONEOFFSET INTEGER${v.descForward ? ', ZASSETDESCRIPTION INTEGER' : ''});
CREATE TABLE ZASSETDESCRIPTION (Z_PK INTEGER PRIMARY KEY, ZASSETATTRIBUTES INTEGER, ZLONGDESCRIPTION VARCHAR);
CREATE TABLE ZKEYWORD (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZUUID VARCHAR);
CREATE TABLE ${v.keywordJoin.table} (${v.keywordJoin.a} INTEGER, ${v.keywordJoin.b} INTEGER);
CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZKIND INTEGER, ZTITLE VARCHAR, ZPARENTFOLDER INTEGER, ZTRASHEDSTATE INTEGER);
CREATE TABLE ${v.albumJoin.table} (${v.albumJoin.a} INTEGER, ${v.albumJoin.b} INTEGER, ${v.albumJoin.order} INTEGER);
CREATE TABLE Z_20ASSETS (Z_20MEMORIES INTEGER, Z_34ASSETS INTEGER);
CREATE TABLE ZPERSON (Z_PK INTEGER PRIMARY KEY, ZFULLNAME VARCHAR, ZDISPLAYNAME VARCHAR);
CREATE TABLE ZDETECTEDFACE (Z_PK INTEGER PRIMARY KEY, ${v.facePerson} INTEGER, ${v.faceAsset} INTEGER, ZCENTERX FLOAT, ZCENTERY FLOAT, ZSIZE FLOAT, ZHIDDEN INTEGER);
`
}

interface AssetSpec {
  id: number
  dir: string
  file: string
  orig: string
  favorite?: number
  hidden?: number
  trashed?: number
  lat?: number
  lon?: number
  title?: string
  caption?: string
  onDisk: boolean
}

const ASSETS: AssetSpec[] = [
  { id: 1, dir: 'A', file: '1111-AAAA.jpeg', orig: 'IMG_0001.JPG', favorite: 1, lat: 41.9, lon: 12.5, title: 'Sunset', caption: 'At the beach', onDisk: true },
  { id: 2, dir: 'B', file: '2222-BBBB.heic', orig: 'IMG_0002.HEIC', hidden: 1, lat: -180, lon: -180, onDisk: true },
  { id: 3, dir: 'C', file: '3333-CCCC.jpeg', orig: 'IMG_0003.JPG', trashed: 1, onDisk: true },
  { id: 4, dir: 'D', file: '4444-DDDD.jpeg', orig: 'IMG_0004.JPG', onDisk: false },
  { id: 5, dir: 'E', file: '5555-EEEE.jpeg', orig: 'IMG_0005.JPG', favorite: 1, lat: 10, lon: 10, onDisk: true }
]

function buildLibrary(bundle: string, v: Variant): DB {
  mkdirSync(join(bundle, 'database'), { recursive: true })
  for (const a of ASSETS) {
    if (!a.onDisk) continue
    mkdirSync(join(bundle, 'originals', a.dir), { recursive: true })
    writeFileSync(join(bundle, 'originals', a.dir, a.file), `original ${a.id}`)
  }
  // An edited render: never read.
  mkdirSync(join(bundle, 'resources', 'renders', 'A'), { recursive: true })
  writeFileSync(join(bundle, 'resources', 'renders', 'A', '1111-AAAA_1_201_a.jpeg'), 'render')
  return buildSqlite(photosDatabaseOf(bundle), photosDdl(v), (db) => {
    for (const [ent, name] of v.entities) insert(db, 'Z_PRIMARYKEY', { Z_ENT: ent, Z_NAME: name })
    for (const a of ASSETS) {
      insert(db, v.asset, {
        Z_PK: a.id,
        ZFILENAME: a.file,
        ZDIRECTORY: a.dir,
        ZDATECREATED: CREATED + a.id,
        ZFAVORITE: a.favorite ?? 0,
        ZHIDDEN: a.hidden ?? 0,
        ZTRASHEDSTATE: a.trashed ?? 0,
        ZLATITUDE: a.lat ?? -180,
        ZLONGITUDE: a.lon ?? -180,
        ZORIENTATION: 1,
        ZWIDTH: 4000,
        ZHEIGHT: 3000,
        ZSAVEDASSETTYPE: 3,
        [v.adjustments]: 0
      })
      insert(db, 'ZADDITIONALASSETATTRIBUTES', {
        Z_PK: 100 + a.id,
        ZASSET: a.id,
        ZORIGINALFILENAME: a.orig,
        ZTITLE: a.title ?? null,
        ZORIGINALWIDTH: 4000,
        ZORIGINALHEIGHT: 3000,
        ZTIMEZONEOFFSET: TZ,
        ...(v.descForward ? { ZASSETDESCRIPTION: a.caption ? 200 + a.id : null } : {})
      })
      if (a.caption) insert(db, 'ZASSETDESCRIPTION', { Z_PK: 200 + a.id, ZASSETATTRIBUTES: 100 + a.id, ZLONGDESCRIPTION: a.caption })
    }
    insert(db, 'ZKEYWORD', { Z_PK: 1, ZTITLE: 'Beach' })
    insert(db, 'ZKEYWORD', { Z_PK: 2, ZTITLE: 'Family' })
    insert(db, 'ZKEYWORD', { Z_PK: 3, ZTITLE: 'Unused' })
    for (const [attr, kw] of [
      [101, 1],
      [101, 2],
      [103, 1] // trashed asset
    ])
      insert(db, v.keywordJoin.table, { [v.keywordJoin.a]: attr, [v.keywordJoin.b]: kw })
    // Top-level folder (3999) > Travel (folder) > Trip (album with 2 then 1); a smart, a shared, a trashed album.
    insert(db, 'ZGENERICALBUM', { Z_PK: 10, ZKIND: 3999, ZTITLE: null, ZPARENTFOLDER: null })
    insert(db, 'ZGENERICALBUM', { Z_PK: 11, ZKIND: 4000, ZTITLE: 'Travel', ZPARENTFOLDER: 10 })
    insert(db, 'ZGENERICALBUM', { Z_PK: 12, ZKIND: 2, ZTITLE: 'Trip', ZPARENTFOLDER: 11 })
    insert(db, 'ZGENERICALBUM', { Z_PK: 13, ZKIND: 1507, ZTITLE: 'Smart', ZPARENTFOLDER: 10 })
    insert(db, 'ZGENERICALBUM', { Z_PK: 14, ZKIND: 1505, ZTITLE: 'Shared', ZPARENTFOLDER: null })
    insert(db, 'ZGENERICALBUM', { Z_PK: 15, ZKIND: 2, ZTITLE: 'Old', ZPARENTFOLDER: 10, ZTRASHEDSTATE: 1 })
    const j = v.albumJoin
    insert(db, j.table, { [j.a]: 12, [j.b]: 1, [j.order]: 2048 })
    insert(db, j.table, { [j.a]: 12, [j.b]: 2, [j.order]: 1024 })
    insert(db, j.table, { [j.a]: 15, [j.b]: 1, [j.order]: 1 })
    insert(db, 'Z_20ASSETS', { Z_20MEMORIES: 12, Z_34ASSETS: 5 })
    insert(db, 'ZPERSON', { Z_PK: 1, ZFULLNAME: 'Alice Doe', ZDISPLAYNAME: 'Alice' })
    insert(db, 'ZPERSON', { Z_PK: 2, ZFULLNAME: '', ZDISPLAYNAME: 'Bob' })
    insert(db, 'ZPERSON', { Z_PK: 3, ZFULLNAME: null, ZDISPLAYNAME: null })
    const face = (id: number, person: number, asset: number, cx: number, cy: number, size: number, hidden = 0) =>
      insert(db, 'ZDETECTEDFACE', { Z_PK: id, [v.facePerson]: person, [v.faceAsset]: asset, ZCENTERX: cx, ZCENTERY: cy, ZSIZE: size, ZHIDDEN: hidden })
    face(1, 1, 1, 0.5, 0.75, 0.2) // named, bottom-left origin → top-left y 0.25
    face(2, 2, 2, 0.3, 0.5, 0.1, 1) // hidden face: skipped
    face(3, 3, 2, 0.6, 0.5, 0.1) // unnamed person: skipped
  })
}

let work: string
let cat: TestCatalog
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'ck-imp-apple-'))
  cat = createCatalog()
})
afterEach(() => {
  cat.cleanup()
  rmSync(work, { recursive: true, force: true })
})

describe('photosFaceBox', () => {
  it('converts a bottom-left-origin center and long-edge diameter into a top-left box', () => {
    const b = photosFaceBox(0.5, 0.75, 0.2, 4000, 3000)!
    expect(b.x).toBeCloseTo(0.4, 6)
    expect(b.w).toBeCloseTo(0.2, 6)
    expect(b.h).toBeCloseTo(0.2667, 3)
    expect(b.y).toBeCloseTo(0.25 - 0.1333, 3)
    // Clamped at the frame; degenerate input rejected.
    expect(photosFaceBox(0.02, 0.5, 0.2, 1000, 1000)).toMatchObject({ x: 0 })
    expect(photosFaceBox(0.5, 0.5, 0, 1000, 1000)).toBeNull()
  })
})

describe.each(VARIANTS)('Apple Photos importer — $name', (v) => {
  it('reads assets, keywords, albums, faces and locations; matches in place; applies and undoes', async () => {
    const bundle = join(work, 'Photos Library.photoslibrary')
    buildLibrary(bundle, v).close()
    const originals = originalsDirOf(bundle)
    expect(originals).toBe(join(bundle, 'originals'))

    const src = openSourceSnapshot(photosDatabaseOf(bundle))
    const catalog = readApplePhotos(src.db, bundle)
    src.close()
    expect(catalog.kind).toBe('applephotos')
    expect(catalog.images.map((i) => i.id).sort()).toEqual([1, 2, 4, 5]) // trashed asset 3 skipped
    const img1 = catalog.images.find((i) => i.id === 1)!
    expect(img1).toMatchObject({
      path: join(originals, 'A', '1111-AAAA.jpeg'),
      name: '1111-AAAA.jpeg',
      displayName: 'IMG_0001.JPG',
      favorite: true,
      hidden: false,
      title: 'Sunset',
      caption: 'At the beach',
      location: { lat: 41.9, lon: 12.5 },
      missingOriginal: false,
      dims: [4000, 3000],
      taken: (CREATED + 1 + 978_307_200 + TZ) * 1000
    })
    expect(img1.keywords.sort()).toEqual([1, 2])
    expect(img1.faces).toHaveLength(1)
    expect(img1.faces[0].name).toBe('Alice Doe')
    expect(catalog.images.find((i) => i.id === 2)).toMatchObject({ hidden: true, location: null, faces: [] })
    expect(catalog.images.find((i) => i.id === 4)).toMatchObject({ missingOriginal: true })
    const trip = catalog.collections.find((c) => c.name === 'Trip')!
    expect(trip).toMatchObject({ kind: 'album', images: [2, 1], parent: 11 })
    expect(catalog.collections.find((c) => c.name === 'Travel')).toMatchObject({ kind: 'folder', parent: null })
    expect(catalog.collections.map((c) => c.name).sort()).toEqual(['Travel', 'Trip'])
    expect(catalog.notes.join('\n')).toMatch(/Recently Deleted/)
    expect(catalog.notes.join('\n')).toMatch(/2 shared or smart albums/)

    // The originals folder catalogued in place (as the importer's "Add Originals Folder" does); 5555 already has GPS.
    const ids = registerPhotos(cat.db, [{ rel: 'A/1111-AAAA.jpeg' }, { rel: 'B/2222-BBBB.heic' }, { rel: 'E/5555-EEEE.jpeg' }], originals)
    const p5 = ids.get('E/5555-EEEE.jpeg')!
    cat.db.prepare(`UPDATE photos SET has_gps = 1, favorite = 1 WHERE id = ?`).run(p5)
    cat.db.prepare(`INSERT INTO photo_location(photo_id, lat, lon, source) VALUES (?, 1, 2, 'exif')`).run(p5)

    const plan = buildPlan(catalog, cat.db)
    expect(plan.preview).toMatchObject({
      kind: 'applephotos',
      images: 4,
      matched: 3,
      matchedByPath: 3,
      unmatched: 0,
      notDownloaded: 1,
      notDownloadedNames: ['IMG_0004.JPG'],
      favorites: 1,
      hidden: 1,
      locations: 1,
      keywords: 2,
      keywordAssignments: 2,
      collections: 1,
      collectionItems: 2,
      faces: 1,
      people: 1
    })
    expect(plan.preview.notes.join('\n')).toMatch(/not downloaded/)

    const { sinks, log } = testSinks(cat.db)
    const located: number[][] = []
    sinks.locationsChanged = (l) => located.push(l)
    const rec = emptyRecord()
    await applyPlan(plan, ALL, sinks, rec, noop)
    const p1 = ids.get('A/1111-AAAA.jpeg')!
    const p2 = ids.get('B/2222-BBBB.heic')!
    const row = (id: number) => cat.db.prepare(`SELECT favorite, hidden, title, caption, has_gps FROM photos WHERE id = ?`).get(id) as Record<string, unknown>
    expect(row(p1)).toEqual({ favorite: 1, hidden: 0, title: 'Sunset', caption: 'At the beach', has_gps: 1 })
    expect(row(p2)).toMatchObject({ favorite: 0, hidden: 1, has_gps: 0 })
    expect(cat.db.prepare(`SELECT lat, lon, source FROM photo_location WHERE photo_id = ?`).get(p1)).toEqual({ lat: 41.9, lon: 12.5, source: 'manual' })
    expect(cat.db.prepare(`SELECT lat, lon, source FROM photo_location WHERE photo_id = ?`).get(p5)).toEqual({ lat: 1, lon: 2, source: 'exif' })
    expect(located).toEqual([[p1]])
    expect(rec.stats).toMatchObject({ favorites: 1, hidden: 1, locations: 1, text: 2, tagsAssigned: 2, albumItems: 2, faces: 1, peopleCreated: 1 })
    expect(log.tagPaths.map((s) => s.join('|')).sort()).toEqual(['Beach', 'Family'])
    const albums = cat.db.prepare(`SELECT a.name, a.kind, p.name AS parent FROM albums a LEFT JOIN albums p ON p.id = a.parent_id ORDER BY a.id`).all()
    expect(albums).toEqual([
      { name: 'Imported from Apple Photos', kind: 'folder', parent: null },
      { name: 'Travel', kind: 'folder', parent: 'Imported from Apple Photos' },
      { name: 'Trip', kind: 'album', parent: 'Travel' }
    ])
    expect(cat.db.prepare(`SELECT photo_id FROM album_photos ORDER BY position`).pluck().all()).toEqual([p2, p1])
    const [seed] = log.seeded
    expect(seed.photoId).toBe(p1)
    expect(seed.regions[0].name).toBe('Alice Doe')
    expect(seed.regions[0].x).toBeCloseTo(0.4, 6)
    expect(seed.regions[0].y).toBeCloseTo(0.25 - 0.4 / 3, 4)

    // Undo restores favorites/hidden/text and removes the imported location, tags, albums, faces and people.
    const kept = await revertApplied(rec, sinks)
    expect(kept).toBe(0)
    expect(row(p1)).toEqual({ favorite: 0, hidden: 0, title: null, caption: null, has_gps: 0 })
    expect(row(p2)).toMatchObject({ hidden: 0 })
    expect(row(p5)).toMatchObject({ favorite: 1, has_gps: 1 })
    expect(cat.db.prepare(`SELECT count(*) FROM photo_location WHERE photo_id = ?`).pluck().get(p1)).toBe(0)
    expect(cat.db.prepare(`SELECT count(*) FROM albums`).pluck().get()).toBe(0)
    expect(cat.db.prepare(`SELECT count(*) FROM people`).pluck().get()).toBe(0)
    expect(located).toEqual([[p1], [p1]])
  })

  it('falls back to name + size/date for referenced files and rejects non-Photos databases', () => {
    const bundle = join(work, 'Other.photoslibrary')
    const db = buildLibrary(bundle, v)
    db.prepare(`UPDATE ${v.asset} SET ZSAVEDASSETTYPE = 10 WHERE Z_PK = 4`).run()
    db.close()
    const src = openSourceSnapshot(photosDatabaseOf(bundle))
    const catalog = readApplePhotos(src.db, bundle)
    src.close()
    const ref = catalog.images.find((i) => i.id === 4)!
    expect(ref).toMatchObject({ name: 'IMG_0004.JPG', path: 'IMG_0004.JPG', missingOriginal: false })
    expect(catalog.notes.join('\n')).toMatch(/referenced photo/)
    const elsewhere = mkdtempSync(join(work, 'elsewhere-'))
    writeFileSync(join(elsewhere, 'IMG_0004.JPG'), 'x')
    registerPhotos(cat.db, [{ rel: 'IMG_0004.JPG', taken: ref.taken, width: 3000, height: 4000 }], elsewhere)
    const plan = buildPlan(catalog, cat.db)
    expect(plan.preview).toMatchObject({ matched: 1, matchedByName: 1, notDownloaded: 0 })

    const other = new Database(join(work, 'x.sqlite'))
    other.exec('CREATE TABLE foo (a)')
    expect(() => readApplePhotos(other, work)).toThrow(/Not an Apple Photos library/)
    other.close()
  })
})

describe('Full Disk Access', () => {
  // Windows has no permission bits: chmod 000 leaves a file readable there.
  it.skipIf(process.platform === 'win32')('reports EACCES/EPERM reading the source as a PERMISSION error the UI can offer System Settings for', () => {
    const file = join(work, 'Photos.sqlite')
    new Database(file).close()
    chmodSync(file, 0o000)
    let error: unknown = null
    try {
      openSourceSnapshot(file).close()
    } catch (err) {
      error = err
    } finally {
      chmodSync(file, 0o644)
    }
    expect(error).toBeInstanceOf(RpcError)
    expect(error).toMatchObject({ code: 'PERMISSION', details: { fullDiskAccess: true }, message: expect.stringMatching(/Full Disk Access/) })
  })
})

describe('Photos library bundles are never written', () => {
  it('recognises paths inside photo library bundles', () => {
    expect(insideLibraryBundle('/Users/a/Pictures/Photos Library.photoslibrary/originals/A/x.jpeg')).toBe(true)
    expect(insideLibraryBundle('/Users/a/Pictures/Photos Library.photoslibrary')).toBe(true)
    expect(insideLibraryBundle('/Volumes/X/Old.aplibrary/Masters/2010/a.jpg')).toBe(true)
    expect(insideLibraryBundle('/Users/a/Pictures/photoslibrary-notes/a.jpg')).toBe(false)
    expect(libraryBundleOf('/P/Photos Library.photoslibrary/originals/A')).toBe('/P/Photos Library.photoslibrary')
    expect(libraryBundleOf('/P/Photos Library.photoslibrary')).toBe('/P/Photos Library.photoslibrary')
    expect(libraryBundleOf('/P/other')).toBeNull()
  })

  it('migration 0018 makes existing bundle roots read-only and accepts Apple Photos import runs', () => {
    const db = new Database(join(work, 'old.sqlite'))
    // A catalog from before 0018 (step by step from migrations/legacy), then opened by this build (init baseline).
    migrate(
      db,
      loadLegacyMigrations().filter((m) => m.version < 18)
    )
    const ins = db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, ?, 0)`)
    ins.run('/P/Photos Library.photoslibrary/originals', 'originals')
    ins.run('/P/Trips', 'Trips')
    db.prepare(`INSERT INTO import_runs(kind, source_path, status, created_at, applied_json) VALUES ('lightroom', '/x.lrcat', 'done', 1, '{}')`).run()
    migrate(db, loadMigrations())
    expect(db.prepare(`SELECT display_name, read_only, write_policy FROM roots ORDER BY id`).all()).toEqual([
      { display_name: 'originals', read_only: 1, write_policy: 'catalog' },
      { display_name: 'Trips', read_only: 0, write_policy: null }
    ])
    expect(db.prepare(`SELECT kind, applied_json FROM import_runs`).get()).toEqual({ kind: 'lightroom', applied_json: '{}' })
    db.prepare(`INSERT INTO import_runs(kind, source_path, status, created_at) VALUES ('applephotos', '/P/Photos Library.photoslibrary', 'preview', 2)`).run()
    db.close()
  })

  it('blocks trash, rename and export targets inside the bundle even when the root flag is not set', () => {
    const bundle = join(work, 'Photos Library.photoslibrary')
    const originals = join(bundle, 'originals')
    mkdirSync(join(originals, 'A'), { recursive: true })
    writeFileSync(join(originals, 'A', 'x.jpeg'), 'x')
    mkdirSync(join(work, 'plain'))
    writeFileSync(join(work, 'plain', 'y.jpeg'), 'y')
    const inBundle = registerPhotos(cat.db, [{ rel: 'A/x.jpeg' }], originals).get('A/x.jpeg')!
    const plain = registerPhotos(cat.db, [{ rel: 'y.jpeg' }], join(work, 'plain')).get('y.jpeg')!
    core.sql = new Sql(cat.db)

    // Main moves only `readOnly: false` paths to the Trash.
    expect(paths({ ids: [inBundle, plain] }).map((p) => [p.id, p.readOnly])).toEqual([
      [inBundle, true],
      [plain, false]
    ])
    // Batch rename (and Organize, same guard) blocks photos in the bundle.
    const opts = { template: 'renamed_{seq:2}', start: 1, sort: 'name' as const, onConflict: 'suffix' as const, keepPairs: true }
    expect(previewRename([inBundle], opts)).toMatchObject({ blocked: 1, rename: 0 })
    expect(previewRename([plain], opts)).toMatchObject({ blocked: 0, rename: 1 })
    // Export / put back refuse destinations in the bundle or in read-only roots.
    expect(readOnlyRootAt(join(originals, 'A'))).toBe(bundle)
    expect(readOnlyRootAt(join(work, 'plain'))).toBeNull()
    cat.db.prepare(`UPDATE roots SET read_only = 1 WHERE current_path = ?`).run(join(work, 'plain'))
    expect(readOnlyRootAt(join(work, 'plain', 'sub'))).toBe('library')
    expect(paths({ ids: [plain] })[0].readOnly).toBe(true)
  })
})
