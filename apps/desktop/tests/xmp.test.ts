import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteTags } from 'exiftool-vendored'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { getTask } from '../src/core/scheduler'
import { setSetting } from '../src/core/settings'
import { mapLabel } from '../src/core/tasks/media-tasks'
import { buildXmpTags, exifDate, sidecarNameFor, type XmpState } from '../src/core/xmp/sidecar'
import { loadXmpState } from '../src/core/xmp/state'
import { XMP_TASK, markXmpDirty, registerXmpContributor, registerXmpTask } from '../src/core/xmp/sync'
import { applyToCatalog, ownedFromCatalog, ownedFromFile, reconcile, resolveField, saveSources } from '../src/core/xmp/owned'
import { revertInfo, revertPhoto } from '../src/core/xmp/revert'
import { ensureTagPath } from '../src/core/tags/model'
import { endExiftool, readMetadata, writeSidecar, type MetadataRecord } from '../src/media/metadata'
import { readDetails, writeDetails } from '../src/core/shows/store'
import { EMPTY_EVENT_DETAILS, countryName, normDetails } from '@shared/event-details'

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
  creator: 'Ann Example',
  copyright: '© 2025 Ann Example',
  tags: [['Places', 'Italy', 'Rome'], ['Vacation'], ['People', 'Ünïcode, comma']],
  gps: { lat: -41.25, lon: 12.5, alt: 30 },
  taken: { local: Date.UTC(2025, 4, 3, 10, 11, 12), offsetMin: 120 },
  event: { name: 'Şebnem Ferah', cast: ['Şebnem Ferah', 'Işık Kaya'], venue: 'Küçük Çiftlik Park', city: 'İstanbul', country: 'TR' }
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
      'XMP-dc:Creator': ['Ann Example'],
      'XMP-dc:Rights': '© 2025 Ann Example',
      'XMP-exif:GPSLatitude': -41.25,
      'XMP-exif:DateTimeOriginal': '2025:05:03 10:11:12+02:00'
    })
    expect(buildXmpTags(STATE, { red: 'Rot', yellow: 'Gelb', green: 'Grün', blue: 'Blau', purple: 'Lila' })['XMP-xmp:Label']).toBe('Grün')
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

  it('maps event details to IPTC Extension / Photoshop tags; type and date stay catalog-only', () => {
    const t = buildXmpTags(STATE)
    expect(t).toMatchObject({
      'XMP-iptcExt:Event': 'Şebnem Ferah',
      'XMP-iptcExt:PersonInImage': ['Şebnem Ferah', 'Işık Kaya'],
      'XMP-iptcCore:Location': 'Küçük Çiftlik Park',
      'XMP-photoshop:City': 'İstanbul',
      'XMP-photoshop:Country': countryName('TR'),
      'XMP-iptcCore:CountryCode': 'TR'
    })
    // A country name is written as is, without a code; empty fields clear their tags.
    const named = buildXmpTags({ ...STATE, event: { name: null, cast: [], venue: null, city: null, country: 'Türkiye' } })
    expect(named['XMP-photoshop:Country']).toBe('Türkiye')
    expect(named['XMP-iptcCore:CountryCode']).toBeNull()
    expect(named['XMP-iptcExt:Event']).toBeNull()
    expect(named['XMP-iptcExt:PersonInImage']).toBeNull()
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

  it('reads event details back from XMP and from IPTC-IIM (Sub-location, City, Country)', async () => {
    const img = join(dir, 'event.jpg')
    copyFileSync(FIXTURE, img)
    const xmp = join(dir, 'event.xmp')
    // No colour label: mapping label names needs the settings store, which this describe has no catalog for.
    await writeSidecar(xmp, buildXmpTags({ ...STATE, label: null }) as WriteTags)
    const side = ownedFromFile((await readMetadata(img, xmp)).owned.sidecar!)
    expect(side).toMatchObject({
      event_name: 'Şebnem Ferah',
      event_cast: ['Şebnem Ferah', 'Işık Kaya'],
      event_venue: 'Küçük Çiftlik Park',
      event_city: 'İstanbul',
      event_country: 'TR'
    })
    // IPTC-IIM in the file itself (a test copy; ASCII because IIM defaults to Latin-1).
    await writeSidecar(img, {
      'IPTC:Sub-location': 'Kucuk Ciftlik Park',
      'IPTC:City': 'ISTANBUL',
      'IPTC:Country-PrimaryLocationName': 'Turkey',
      'IPTC:Country-PrimaryLocationCode': 'TR'
    } as WriteTags) // group-prefixed keys are passed through by exiftool-vendored
    const emb = ownedFromFile((await readMetadata(img, null)).owned.embedded)
    expect(emb).toMatchObject({ event_venue: 'Kucuk Ciftlik Park', event_city: 'ISTANBUL' })
    // Name + code: the code is kept when the name is that code's (ICU) name, otherwise the name.
    expect(emb.event_country).toBe(countryName('TR') === 'Turkey' ? 'TR' : 'Turkey')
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
    const files = Object.fromEntries(
      ['0001_init.sql', '0005_organize.sql', '0010_metadata_safety.sql', '0017_event_details.sql'].map((f) => [
        f,
        readFileSync(join(APP, 'migrations', f), 'utf8')
      ])
    )
    migrate(db, loadMigrations(files))
    core.sql = new Sql(db)
    const [ea, eb] = pair()
    // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
    new RpcPeer(eb, {
      metadata: (p: { items: { path: string; sidecar: string | null }[] }) =>
        Promise.all(p.items.map((item) => readMetadata(item.path, item.sidecar).catch((e: unknown) => ({ error: String(e) })))),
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

describe('sidecar data safety (META-06), revert (META-05), label names (RATE-02)', () => {
  const run = (ids: number[]) => getTask(XMP_TASK)!.run(ids, { signal: new AbortController().signal })
  let db: Database.Database
  let xmp: string
  const side = async () => (await readMetadata(xmp, null)).raw
  const edit = (sql: string) => db.prepare(`UPDATE photos SET ${sql}, user_rev = user_rev + 1 WHERE id = 10`).run()

  beforeAll(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    const files = Object.fromEntries(
      ['0001_init.sql', '0005_organize.sql', '0010_metadata_safety.sql', '0017_event_details.sql'].map((f) => [
        f,
        readFileSync(join(APP, 'migrations', f), 'utf8')
      ])
    )
    migrate(db, loadMigrations(files))
    core.sql = new Sql(db)
    const [ea, eb] = pair()
    // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
    new RpcPeer(eb, {
      metadata: (p: { items: { path: string; sidecar: string | null }[] }) =>
        Promise.all(p.items.map((item) => readMetadata(item.path, item.sidecar).catch((e: unknown) => ({ error: String(e) })))),
      writeSidecar: (p: { path: string; tags: WriteTags }) => writeSidecar(p.path, p.tags)
    })
    core.media.set(new RpcPeer(ea))
    const lib = mkdtempSync(join(dir, 'safe-'))
    copyFileSync(FIXTURE, join(lib, 'a.jpg'))
    xmp = join(lib, 'a.xmp')
    db.exec(`
      INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '${lib.replace(/'/g, "''")}', 'lib', 0);
      INSERT INTO folders(id, root_id, parent_id, rel_path, name) VALUES (1, 1, NULL, '', 'lib');
      INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, rating, title, user_rev) VALUES (10, 'p10', 'image', 'jpg', 0, 0, 2, 'CK title', 1);
      INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, 10, 'primary', 'a.jpg', 'a.jpg', 'jpg', 1, 0, 0);
    `)
    if (!getTask(XMP_TASK)) registerXmpTask()
  })

  it('never overwrites a field another app changed since the last write; records a conflict; adopts untouched fields', async () => {
    await run([10])
    expect((await side()).Title).toBe('CK title')
    // Another app edits the sidecar after CK wrote it…
    await writeSidecar(xmp, { 'XMP-dc:Title': 'Lightroom title', 'XMP-xmp:Rating': 5 } as WriteTags)
    // …and the user edits the same title in CK before the next sync.
    edit(`title = 'CK new'`)
    await run([10])
    const raw = await side()
    expect(raw.Title).toBe('Lightroom title')
    expect(db.prepare('SELECT field, ck_val, file_val FROM xmp_conflicts WHERE photo_id = 10').all()).toEqual([
      { field: 'title', ck_val: '"CK new"', file_val: '"Lightroom title"' }
    ])
    // The rating was changed only by the other app: the catalog follows the file, nothing is reported.
    expect(raw.Rating).toBe(5)
    expect((db.prepare('SELECT rating FROM photos WHERE id = 10').get() as { rating: number }).rating).toBe(5)

    // Keep CK value: the next sync writes it and the conflict is gone.
    expect(resolveField(10, 'title', 'keep')).toBe(true)
    markXmpDirty([10])
    await run([10])
    expect((await side()).Title).toBe('CK new')
    expect(db.prepare('SELECT count(*) n FROM xmp_conflicts').get()).toEqual({ n: 0 })
  }, 60000)

  it('reverts the latest sidecar write: catalog and sidecar get the before-values back', async () => {
    edit('rating = 1')
    await run([10])
    expect((await side()).Rating).toBe(1)
    const r = await revertPhoto(10)
    expect(r.reverted).toContain('rating')
    expect(r.skipped).toEqual([])
    expect((db.prepare('SELECT rating FROM photos WHERE id = 10').get() as { rating: number }).rating).toBe(5)
    expect((await side()).Rating).toBe(5)
    expect(db.prepare(`SELECT count(*) n FROM metadata_journal WHERE photo_id = 10 AND field = 'XMP-xmp:Rating' AND reverted_at IS NOT NULL`).get()).toEqual({
      n: 1
    })
  }, 60000)

  it('writes and reads colour labels with the configured names, rewriting labels when the names change', async () => {
    const names = { red: 'Red', yellow: 'Yellow', green: 'Client OK', blue: 'Blue', purple: 'Purple' }
    await setSetting('metadata.labelNames', names)
    edit(`color_label = 'green'`)
    await run([10])
    expect((await side()).Label).toBe('Client OK')
    expect(mapLabel('client ok')).toBe('green')
    await setSetting('metadata.labelNames', { ...names, green: 'Approved' })
    await run([10])
    expect((await side()).Label).toBe('Approved')
    expect(db.prepare('SELECT count(*) n FROM xmp_conflicts').get()).toEqual({ n: 0 })
  }, 60000)

  it('label rename: never rewrites a label another app changed, in write and read mode', async () => {
    const names = { red: 'Red', yellow: 'Yellow', green: 'Approved', blue: 'Blue', purple: 'Purple' }
    await writeSidecar(xmp, { 'XMP-xmp:Label': 'Blue' } as WriteTags)
    await setSetting('metadata.labelNames', { ...names, green: 'Ready' })
    // Read mode (e.g. root offline): the external change is adopted, not hidden behind the pending rename.
    const file = ownedFromCatalog(10)!
    reconcile(10, { ...file, label: 'red' }, 'read')
    expect(db.prepare('SELECT color_label FROM photos WHERE id = 10').get()).toEqual({ color_label: 'red' })
    edit(`color_label = 'green'`)
    await setSetting('metadata.labelNames', names)
    // Write mode: the sidecar holds "Blue" (not the last reconciled label) → normal merge, no forced rewrite.
    await run([10])
    expect((await side()).Label).toBe('Blue')
  }, 60000)

  it('revert keeps unsynced CK edits of other fields pending', async () => {
    await run([10])
    db.prepare('DELETE FROM xmp_conflicts').run()
    edit('rating = 3')
    await run([10])
    edit(`title = 'unsynced'`)
    expect((await revertPhoto(10)).reverted).toEqual(['rating'])
    await run([10])
    expect((await side()).Title).toBe('unsynced')
  }, 60000)

  it('revert skips a date another app changed and ignores face-only writes', async () => {
    const batch = Date.now() + 1e9
    await writeSidecar(xmp, { 'XMP-exif:DateTimeOriginal': '2021:02:03 04:05:06' } as WriteTags)
    db.prepare(
      `INSERT INTO metadata_journal(batch_id, photo_id, target, target_path, field, before_val, after_val, applied_at) VALUES (?, 10, 'sidecar', ?, 'XMP-exif:DateTimeOriginal', NULL, ?, 0)`
    ).run(batch, xmp, JSON.stringify('2020:01:01 10:00:00'))
    db.prepare(
      `INSERT INTO metadata_journal(batch_id, photo_id, target, target_path, field, before_val, after_val, applied_at) VALUES (?, 10, 'sidecar', ?, 'RegionInfo', '"(regions)"', '{}', 1)`
    ).run(batch + 1, xmp)
    expect(revertInfo(10)?.fields).toEqual(['date'])
    const r = await revertPhoto(10)
    expect(r).toEqual({ reverted: [], skipped: ['date'], unavailable: false })
    expect(String((await side()).DateTimeOriginal)).toContain('2021')
  }, 60000)

  it('reverting the write that created the sidecar restores the embedded values', async () => {
    const lib = dirname(xmp)
    copyFileSync(FIXTURE, join(lib, 'b.jpg'))
    db.exec(`
      INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, rating, title, user_rev) VALUES (11, 'p11', 'image', 'jpg', 0, 0, 4, 'Emb title', 1);
      INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, 11, 'primary', 'b.jpg', 'b.jpg', 'jpg', 1, 0, 0);
    `)
    saveSources(
      11,
      {
        rating: '2',
        label: null,
        title: 'Emb title',
        caption: null,
        creator: null,
        copyright: null,
        keywords: [],
        event_name: null,
        event_cast: [],
        event_venue: null,
        event_city: null,
        event_country: null
      },
      null
    )
    await run([11])
    expect((await readMetadata(join(lib, 'b.xmp'), null)).raw.Rating).toBe(4)
    await revertPhoto(11)
    expect(db.prepare('SELECT rating, title FROM photos WHERE id = 11').get()).toEqual({ rating: 2, title: 'Emb title' })
  }, 60000)

  it('first read without a base: a field differing with an unsynced CK edit is a conflict', () => {
    db.exec(`
      INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, rating, title, user_rev) VALUES (12, 'p12', 'image', 'jpg', 0, 0, 2, NULL, 1);
      INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, 12, 'primary', 'c.jpg', 'c.jpg', 'jpg', 1, 0, 0);
    `)
    const r = reconcile(12, { ...ownedFromCatalog(12)!, title: 'LR title' }, 'read')!
    expect(r.conflicts).toBe(1)
    expect(db.prepare('SELECT field FROM xmp_conflicts WHERE photo_id = 12').all()).toEqual([{ field: 'title' }])
  })

  it('event details: written to the sidecar, merged three-way (conflict, adoption) and reverted from the journal', async () => {
    const lib = dirname(xmp)
    copyFileSync(FIXTURE, join(lib, 'd.jpg'))
    const dx = join(lib, 'd.xmp')
    db.exec(`
      INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, user_rev) VALUES (13, 'p13', 'image', 'jpg', 0, 0, 1);
      INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, 13, 'primary', 'd.jpg', 'd.jpg', 'jpg', 1, 0, 0);
    `)
    const show = normDetails({
      ...EMPTY_EVENT_DETAILS,
      type: 'concert',
      name: 'Şebnem Ferah',
      cast: ['Şebnem Ferah', 'Işık Kaya'],
      date: '2026-11-17',
      venue: 'Küçük Çiftlik Park',
      city: 'İstanbul',
      country: 'tr'
    })
    writeDetails(core.sql.db, 13, show)
    await run([13])
    const raw = async () => (await readMetadata(dx, null)).raw
    expect(await raw()).toMatchObject({
      Event: 'Şebnem Ferah',
      PersonInImage: ['Şebnem Ferah', 'Işık Kaya'],
      Location: 'Küçük Çiftlik Park',
      City: 'İstanbul',
      Country: countryName('TR'),
      CountryCode: 'TR'
    })
    expect(db.prepare(`SELECT count(*) n FROM metadata_journal WHERE photo_id = 13 AND field = 'XMP-iptcExt:PersonInImage'`).get()).toEqual({ n: 1 })

    // Another app renames the event and changes the city; CK changes the city as well before the next sync.
    await writeSidecar(dx, { 'XMP-photoshop:City': 'Istanbul (Avrupa)', 'XMP-iptcExt:Event': 'Şebnem Ferah · Kendi Kendime' } as WriteTags)
    applyToCatalog(13, 'event_city', 'Beşiktaş', true)
    await run([13])
    expect((await raw()).City).toBe('Istanbul (Avrupa)')
    expect(db.prepare('SELECT field, ck_val, file_val FROM xmp_conflicts WHERE photo_id = 13').all()).toEqual([
      { field: 'event_city', ck_val: '"Beşiktaş"', file_val: '"Istanbul (Avrupa)"' }
    ])
    // The name was changed only elsewhere: adopted; the catalog-only type and date are untouched.
    expect(readDetails(db, 13)).toMatchObject({ name: 'Şebnem Ferah · Kendi Kendime', city: 'Beşiktaş', type: 'concert', date: '2026-11-17' })
    expect(resolveField(13, 'event_city', 'keep')).toBe(true)
    markXmpDirty([13])
    await run([13])
    expect((await raw()).City).toBe('Beşiktaş')
    expect(db.prepare('SELECT count(*) n FROM xmp_conflicts WHERE photo_id = 13').get()).toEqual({ n: 0 })

    // Revert the latest write (a venue edit): sidecar and catalog get the previous venue back.
    applyToCatalog(13, 'event_venue', 'Harbiye Açıkhava', true)
    await run([13])
    expect((await raw()).Location).toBe('Harbiye Açıkhava')
    expect(revertInfo(13)?.fields).toEqual(['event_venue'])
    const r = await revertPhoto(13)
    expect(r.reverted).toEqual(['event_venue'])
    expect((await raw()).Location).toBe('Küçük Çiftlik Park')
    expect(readDetails(db, 13)?.venue).toBe('Küçük Çiftlik Park')
  }, 60000)
})
