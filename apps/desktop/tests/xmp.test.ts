import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteTags } from 'exiftool-vendored'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { getTask } from '../src/core/scheduler'
import { buildXmpTags, exifDate, sidecarNameFor, type XmpState } from '../src/core/xmp/sidecar'
import { loadXmpState } from '../src/core/xmp/state'
import { XMP_TASK, markXmpDirty, registerXmpContributor, registerXmpTask } from '../src/core/xmp/sync'
import { ensureTagPath } from '../src/core/tags/model'
import { endExiftool, readMetadata, writeSidecar, type MetadataRecord } from '../src/media/metadata'

/** XMP sidecar naming, field mapping, ExifTool round trip on fixture copies, and the `xmp` sync task end to end. */

const APP = join(__dirname, '..')
const FIXTURE = join(APP, '.cache', 'fixtures', 'library', 'home', 'S73-33208.jpg')
let dir: string

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')

const STATE: XmpState = {
  rating: 4,
  flag: 'pick',
  label: 'green',
  title: 'Skylab',
  caption: 'Crew portrait, 1973',
  tags: [['Places', 'Italy', 'Rome'], ['Vacation'], ['People', 'Ünïcode, comma']],
  gps: { lat: -41.25, lon: 12.5, alt: 30 },
  taken: { local: Date.UTC(2025, 4, 3, 10, 11, 12), offsetMin: 120 }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-xmp-'))
})
afterAll(async () => {
  await endExiftool()
  rmSync(dir, { recursive: true, force: true })
})

describe('sidecar naming (ADR-011)', () => {
  it('uses name.xmp unless another primary shares the stem; the single RAW owns it', () => {
    expect(sidecarNameFor('IMG_1.JPG', ['IMG_2.JPG'], 'basename')).toBe('IMG_1.xmp')
    expect(sidecarNameFor('IMG_1.CR3', ['IMG_1.JPG'], 'basename')).toBe('IMG_1.xmp')
    expect(sidecarNameFor('IMG_1.JPG', ['IMG_1.CR3'], 'basename')).toBe('IMG_1.JPG.xmp')
    expect(sidecarNameFor('img_1.jpg', ['IMG_1.cr3'], 'basename')).toBe('img_1.jpg.xmp')
    // No RAW, or several RAWs, in the group → nobody claims the shared name.
    expect(sidecarNameFor('IMG_1.JPG', ['IMG_1.HEIC'], 'basename')).toBe('IMG_1.JPG.xmp')
    expect(sidecarNameFor('IMG_1.CR3', ['IMG_1.DNG'], 'basename')).toBe('IMG_1.CR3.xmp')
    expect(sidecarNameFor('IMG_1.CR3', [], 'fullname')).toBe('IMG_1.CR3.xmp')
  })
})

describe('field mapping', () => {
  it('maps catalog state to the interoperable XMP tags', () => {
    const t = buildXmpTags(STATE)
    expect(t).toMatchObject({
      'XMP-xmp:Rating': 4,
      'XMP-microsoft:RatingPercent': 75,
      'XMP-xmp:Label': 'Green',
      'XMP-digiKam:ColorLabel': 4,
      'XMP-digiKam:PickLabel': 3,
      'XMP-dc:Subject': ['Rome', 'Vacation', 'Ünïcode, comma'],
      'XMP-lr:HierarchicalSubject': ['Places|Italy|Rome', 'Vacation', 'People|Ünïcode, comma'],
      'XMP-digiKam:TagsList': ['Places/Italy/Rome', 'Vacation', 'People/Ünïcode, comma'],
      'XMP-dc:Title': 'Skylab',
      'XMP-dc:Description': 'Crew portrait, 1973',
      'XMP-exif:GPSLatitude': -41.25,
      'XMP-exif:DateTimeOriginal': '2025:05:03 10:11:12+02:00'
    })
    const rejected = buildXmpTags({ ...STATE, flag: 'reject', label: null, tags: [], gps: undefined, taken: null })
    expect(rejected['XMP-xmp:Rating']).toBe(-1)
    expect(rejected['XMP-digiKam:PickLabel']).toBe(1)
    expect(rejected['XMP-xmp:Label']).toBeNull()
    expect(rejected['XMP-dc:Subject']).toBeNull()
    expect('XMP-exif:GPSLatitude' in rejected).toBe(false)
    expect('XMP-exif:DateTimeOriginal' in rejected).toBe(false)
    expect(buildXmpTags({ ...STATE, gps: null })['XMP-exif:GPSLatitude']).toBeNull()
    expect(exifDate(Date.UTC(2024, 0, 2, 3, 4, 5), -330)).toBe('2024:01:02 03:04:05-05:30')
  })
})

describe('ExifTool round trip', () => {
  it('writes a new sidecar, reads it back through the importer, and merges with foreign tags', async () => {
    const img = join(dir, 'roundtrip.jpg')
    copyFileSync(FIXTURE, img)
    const before = sha(img)
    const xmp = join(dir, 'roundtrip.xmp')
    // Foreign field written by "another app" first: must survive our writes.
    await writeSidecar(xmp, { 'XMP-photoshop:Headline': 'Keep me', 'XMP-dc:Subject': ['Old keyword'] } as WriteTags) // group-prefixed keys are passed through by exiftool-vendored
    await writeSidecar(xmp, buildXmpTags(STATE) as WriteTags)
    const r: MetadataRecord = await readMetadata(img, xmp)
    expect(r.rating).toBe(4)
    expect(r.label).toBe('Green')
    expect(r.pick).toBe(3)
    expect(r.title).toBe('Skylab')
    expect(r.description).toBe('Crew portrait, 1973')
    expect(r.headline).toBe('Keep me')
    expect(r.keywords).toEqual(expect.arrayContaining(['Rome', 'Vacation', 'Ünïcode, comma']))
    expect(r.keywords).not.toContain('Old keyword')
    expect(r.hierarchical).toEqual(expect.arrayContaining(['Places|Italy|Rome', 'Vacation', 'People|Ünïcode, comma']))
    expect(r.gps?.lat).toBeCloseTo(-41.25, 5)
    expect(r.gps?.lon).toBeCloseTo(12.5, 5)
    expect(r.takenLocal).toBe(Date.UTC(2025, 4, 3, 10, 11, 12))
    expect(r.takenOffsetMin).toBe(120)
    expect(r.takenSource).toBe('xmp')
    // Clearing fields removes only those tags.
    await writeSidecar(xmp, buildXmpTags({ ...STATE, label: null, flag: 'reject', tags: [], gps: null, taken: null }) as WriteTags)
    const r2 = await readMetadata(img, xmp)
    expect(r2.rating).toBe(-1)
    expect(r2.label).toBeNull()
    expect(r2.keywords).toEqual([])
    expect(r2.hierarchical).toEqual([])
    // GPS tags are gone from the sidecar (the fixture's embedded EXIF GPS remains visible through the merge).
    expect((await readMetadata(xmp, null)).gps).toBeNull()
    expect(r2.gps?.lat).not.toBeCloseTo(-41.25, 2)
    expect(r2.headline).toBe('Keep me')
    // Originals are never written.
    expect(sha(img)).toBe(before)
  })
})

function pair(): [Endpoint, Endpoint] {
  const a: ((m: unknown) => void)[] = []
  const b: ((m: unknown) => void)[] = []
  return [
    { post: (m) => queueMicrotask(() => b.forEach((cb) => cb(structuredClone(m)))), listen: (cb) => void a.push(cb) },
    { post: (m) => queueMicrotask(() => a.forEach((cb) => cb(structuredClone(m)))), listen: (cb) => void b.push(cb) }
  ]
}

describe('xmp sync task', () => {
  it('writes sidecars for dirty photos, registers them, journals, and respects read-only roots', async () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    const files = Object.fromEntries(['0001_init.sql', '0005_organize.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))
    migrate(db, loadMigrations(files))
    core.sql = new Sql(db)
    const [ea, eb] = pair()
    new RpcPeer(eb, {
      metadata: (p: { items: { path: string; sidecar: string | null }[] }) =>
        Promise.all(p.items.map((it) => readMetadata(it.path, it.sidecar).catch((e: unknown) => ({ error: String(e) })))),
      writeSidecar: (p: { path: string; tags: WriteTags }) => writeSidecar(p.path, p.tags)
    })
    core.media.set(new RpcPeer(ea))

    const lib = mkdtempSync(join(dir, 'lib-'))
    copyFileSync(FIXTURE, join(lib, 'IMG_1.JPG'))
    writeFileSync(join(lib, 'IMG_1.CR3'), 'not really raw')
    copyFileSync(FIXTURE, join(lib, 'solo.jpg'))
    const jpgHash = sha(join(lib, 'IMG_1.JPG'))
    db.exec(`
      INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '${lib.replace(/'/g, "''")}', 'lib', 0);
      INSERT INTO folders(id, root_id, parent_id, rel_path, name) VALUES (1, 1, NULL, '', 'lib');
      INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, rating, user_rev, taken_local, taken_source)
        VALUES (1, 'a', 'image', 'jpg', 0, 0, 3, 1, ${Date.UTC(2025, 4, 3, 10)}, 'user'), (2, 'b', 'raw', 'cr3', 0, 0, 5, 2, NULL, NULL), (3, 'c', 'image', 'jpg', 0, 0, 1, 0, NULL, NULL);
      INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id)
        VALUES (1, 1, 'primary', 'IMG_1.JPG', 'img_1.jpg', 'jpg', 1, 0, 0), (1, 2, 'primary', 'IMG_1.CR3', 'img_1.cr3', 'cr3', 1, 0, 0), (1, 3, 'primary', 'solo.jpg', 'solo.jpg', 'jpg', 1, 0, 0);
      INSERT INTO photo_location(photo_id, lat, lon, source) VALUES (1, 45.5, 9.2, 'manual');
    `)
    const rome = ensureTagPath(db, ['Places', 'Italy', 'Rome'])
    const priv = ensureTagPath(db, ['Private', 'Secret'])
    db.prepare('UPDATE tags SET exportable = 0 WHERE path = ?').run('Private')
    db.prepare(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (1, ?, 'accepted', 'user', 0), (1, ?, 'accepted', 'user', 0)`).run(
      rome,
      priv
    )
    expect(loadXmpState(db, 1)!.state.tags).toEqual([['Places', 'Italy', 'Rome']])

    registerXmpContributor((id) => (id === 1 ? ({ 'XMP-photoshop:Headline': 'from contributor' } as WriteTags) : null)) // contributor keys use group prefixes
    registerXmpTask()
    const task = getTask(XMP_TASK)!
    expect(task.enabled()).toBe(true)
    const errs = await task.run([1, 2, 3], { signal: new AbortController().signal })
    expect([...(errs ?? new Map()).values()].filter(Boolean)).toEqual([])

    const synced = db.prepare('SELECT id, user_rev u, xmp_synced_rev s FROM photos ORDER BY id').all()
    expect(synced).toEqual([
      { id: 1, u: 1, s: 1 },
      { id: 2, u: 2, s: 2 },
      { id: 3, u: 0, s: 0 }
    ])
    // RAW+JPEG share a stem: RAW owns IMG_1.xmp, the JPEG gets IMG_1.JPG.xmp; the clean photo gets none.
    const side = db.prepare(`SELECT photo_id, name, size, mtime_ms FROM files WHERE role = 'sidecar_xmp' ORDER BY photo_id`).all() as {
      photo_id: number
      name: string
      size: number
      mtime_ms: number
    }[]
    expect(side.map((s) => [s.photo_id, s.name])).toEqual([
      [1, 'IMG_1.JPG.xmp'],
      [2, 'IMG_1.xmp']
    ])
    const st = statSync(join(lib, 'IMG_1.JPG.xmp'), { bigint: true })
    expect(side[0].mtime_ms).toBe(Number(st.mtimeNs / 1000000n))
    expect(side[0].size).toBe(Number(st.size))
    const r = await readMetadata(join(lib, 'IMG_1.JPG'), join(lib, 'IMG_1.JPG.xmp'))
    expect(r.rating).toBe(3)
    expect(r.hierarchical).toEqual(['Places|Italy|Rome'])
    expect(r.headline).toBe('from contributor')
    expect(r.gps?.lat).toBeCloseTo(45.5, 5)
    expect(r.takenLocal).toBe(Date.UTC(2025, 4, 3, 10))
    expect(sha(join(lib, 'IMG_1.JPG'))).toBe(jpgHash)
    const journal = db.prepare(`SELECT field, before_val, after_val FROM metadata_journal WHERE photo_id = 1 AND field = 'XMP-xmp:Rating'`).get()
    expect(journal).toEqual({ field: 'XMP-xmp:Rating', before_val: null, after_val: '3' })
    expect((db.prepare(`SELECT count(*) n FROM file_ops_journal WHERE op = 'sidecar_create'`).get() as { n: number }).n).toBe(2)

    // A later edit reuses the registered sidecar and journals before/after values.
    db.prepare('UPDATE photos SET rating = 1, user_rev = user_rev + 1 WHERE id = 1').run()
    await task.run([1], { signal: new AbortController().signal })
    const j2 = db.prepare(`SELECT before_val, after_val FROM metadata_journal WHERE photo_id = 1 AND field = 'XMP-xmp:Rating' ORDER BY id DESC`).get()
    expect(j2).toEqual({ before_val: '3', after_val: '1' })
    expect((db.prepare(`SELECT count(*) n FROM files WHERE role = 'sidecar_xmp'`).get() as { n: number }).n).toBe(2)

    // Read-only roots stay pending; markXmpDirty forces a rewrite without counting as a user edit.
    db.prepare('UPDATE roots SET read_only = 1').run()
    markXmpDirty([3])
    expect(db.prepare('SELECT user_rev u, xmp_synced_rev s FROM photos WHERE id = 3').get() as { u: number; s: number }).toEqual({ u: 0, s: -1 })
    await task.run([3], { signal: new AbortController().signal })
    expect((db.prepare('SELECT xmp_synced_rev s FROM photos WHERE id = 3').get() as { s: number }).s).toBe(-1)
    db.prepare('UPDATE roots SET read_only = 0').run()
    await task.run([3], { signal: new AbortController().signal })
    expect((db.prepare('SELECT xmp_synced_rev s FROM photos WHERE id = 3').get() as { s: number }).s).toBe(0)
    expect(db.prepare(`SELECT name FROM files WHERE photo_id = 3 AND role = 'sidecar_xmp'`).get()).toEqual({ name: 'solo.xmp' })
  }, 60000)
})
