import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CONFIG_FILE,
  CatalogError,
  RECENT_MAX,
  catalogFolderFor,
  catalogKey,
  checkDefaultCatalog,
  createCatalogFolder,
  customCatalogPaths,
  defaultCatalogPaths,
  forgetCatalog,
  inspectCatalogFolder,
  localCacheDir,
  nameFromFolder,
  readCatalogsConfig,
  readManifest,
  rememberCatalog,
  writeCatalogsConfig,
  type CatalogProblem
} from '../src/main/catalogs'
import { LOCK_FILE, STALE_FOREIGN_MS, acquireLock, classifyLock, inspectLock, readLock, releaseLock, touchLock, type LockEnv } from '../src/main/catalog-lock'
import { latestSchemaVersion } from '../src/node/schema'
import { loadMigrations, migrate } from '../src/core/db'
import { isNetworkFs, joinRel, mountOf, parseDiskutilPlist, parseMountTable, relInside, volumeKind, type VolumeInfo } from '../src/node/volumes'
import { locationRecord, portableCandidates, sameVolume } from '../src/core/roots'

/** Multiple / portable catalogs: pure logic with temp dirs (no Electron, never the real userData). */

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-catalogs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const problemOf = (fn: () => unknown): CatalogProblem | null => {
  try {
    fn()
    return null
  } catch (e) {
    if (e instanceof CatalogError) return e.problem
    throw e
  }
}

/** An absolute path as this system spells it (`/Volumes/T7`, or `C:\Volumes\T7` on Windows). */
const P = (path: string): string => resolve(path)

describe('catalog paths', () => {
  it('keeps the default catalog exactly where it always was', () => {
    const ud = join(dir, 'userData')
    const p = defaultCatalogPaths(ud, join(ud, 'cache'))
    expect(p).toMatchObject({
      isDefault: true,
      key: 'default',
      folder: ud,
      catalogDir: join(ud, 'catalog'),
      backupDir: join(ud, 'backups'),
      cacheDir: join(ud, 'cache')
    })
  })

  it('puts everything of a custom catalog in its folder, caches optionally on this Mac', () => {
    const ud = join(dir, 'userData')
    const folder = join(dir, 'Travel.ckcatalog')
    const m = createCatalogFolder(folder)
    expect(m.name).toBe('Travel')
    const inside = customCatalogPaths(folder, m, ud)
    expect(inside).toMatchObject({
      isDefault: false,
      catalogDir: folder,
      backupDir: join(folder, 'backups'),
      cacheDir: join(folder, 'cache'),
      cachesInside: true
    })
    expect(inside.key).toBe(catalogKey(folder))
    expect(inside.key).toMatch(/^[0-9a-f]{16}$/)
    const local = customCatalogPaths(folder, { ...m, caches: 'local' }, ud)
    expect(local.cacheDir).toBe(localCacheDir(ud, m.id))
    expect(local.cachesInside).toBe(false)
  })

  it('names catalog folders with the .ckcatalog extension', () => {
    expect(catalogFolderFor('/Volumes/T7/Family')).toBe(P('/Volumes/T7/Family.ckcatalog'))
    expect(catalogFolderFor('/Volumes/T7/Family.ckcatalog')).toBe(P('/Volumes/T7/Family.ckcatalog'))
    expect(nameFromFolder('/Volumes/T7/Family.ckcatalog')).toBe('Family')
    expect(nameFromFolder('/Volumes/T7/Old catalog')).toBe('Old catalog')
  })

  it('derives the newest schema version from the bundled migrations', () => {
    expect(latestSchemaVersion()).toBe(loadMigrations().at(-1)!.version)
    expect(latestSchemaVersion({ '../../migrations/0001_a.sql': '', '../../migrations/0042_b.sql': '' })).toBe(42)
  })
})

describe('recent catalogs (machine config)', () => {
  it('defaults to the default catalog and survives a corrupt file', () => {
    expect(readCatalogsConfig(dir)).toEqual({ last: null, recent: [], forceLock: null })
    writeFileSync(join(dir, CONFIG_FILE), '{"last": "/x", "rec')
    expect(readCatalogsConfig(dir).last).toBeNull()
  })

  it('keeps the most recent first, deduplicated by folder and capped', () => {
    let cfg = readCatalogsConfig(dir)
    for (let i = 0; i < RECENT_MAX + 3; i++) cfg = rememberCatalog(cfg, { path: `/c/${i}.ckcatalog`, id: `id-${i}`, name: `C${i}` }, 1000 + i)
    cfg = rememberCatalog(cfg, { path: '/c/5.ckcatalog/', id: 'id-5', name: 'C5' }, 5000)
    expect(cfg.recent).toHaveLength(RECENT_MAX)
    expect(cfg.recent[0]).toMatchObject({ path: P('/c/5.ckcatalog'), openedAt: 5000 })
    expect(cfg.recent.filter((r) => r.path === P('/c/5.ckcatalog'))).toHaveLength(1)
    expect(cfg.recent.some((r) => r.path === P('/c/0.ckcatalog'))).toBe(false)
    writeCatalogsConfig(dir, { ...cfg, last: '/c/5.ckcatalog' })
    const back = readCatalogsConfig(dir)
    expect(back.last).toBe('/c/5.ckcatalog')
    expect(back.recent).toEqual(cfg.recent)
  })

  it('forgetting the last catalog falls back to the default one', () => {
    let cfg = rememberCatalog(readCatalogsConfig(dir), { path: '/a.ckcatalog', id: 'a', name: 'A' })
    cfg = rememberCatalog({ ...cfg, last: '/a.ckcatalog' }, { path: '/b.ckcatalog', id: 'b', name: 'B' })
    cfg = forgetCatalog(cfg, '/a.ckcatalog')
    expect(cfg.last).toBeNull()
    expect(cfg.recent.map((r) => r.name)).toEqual(['B'])
  })
})

describe('opening a catalog folder', () => {
  const latest = loadMigrations().at(-1)!.version

  it('accepts a new (still empty) catalog and refuses non-catalogs', () => {
    const folder = join(dir, 'New.ckcatalog')
    createCatalogFolder(folder, { name: 'New one', cachesInside: false })
    const r = inspectCatalogFolder(folder, latest)
    expect(r.schemaVersion).toBeNull()
    expect(r.manifest).toMatchObject({ name: 'New one', caches: 'local' })
    expect(problemOf(() => inspectCatalogFolder(join(dir, 'nope'), latest))).toBe('missing')
    mkdirSync(join(dir, 'empty'))
    expect(problemOf(() => inspectCatalogFolder(join(dir, 'empty'), latest))).toBe('not-catalog')
    writeFileSync(join(dir, 'empty', 'catalog.sqlite'), 'not a database at all, just text that is long enough')
    expect(problemOf(() => inspectCatalogFolder(join(dir, 'empty'), latest))).toBe('unreadable')
  })

  it('refuses to create over an existing non-empty folder', () => {
    mkdirSync(join(dir, 'Busy.ckcatalog'))
    writeFileSync(join(dir, 'Busy.ckcatalog', 'photo.jpg'), 'x')
    expect(problemOf(() => createCatalogFolder(join(dir, 'Busy.ckcatalog')))).toBe('exists')
  })

  it('refuses a catalog written by a newer app (and a newer default catalog)', () => {
    const folder = join(dir, 'Future.ckcatalog')
    createCatalogFolder(folder)
    const db = new Database(join(folder, 'catalog.sqlite'))
    migrate(db, loadMigrations())
    db.pragma(`user_version = ${latest + 1}`)
    db.close()
    expect(problemOf(() => inspectCatalogFolder(folder, latest))).toBe('newer')
    expect(problemOf(() => checkDefaultCatalog(folder, latest))).toBe('newer')
    expect(checkDefaultCatalog(join(dir, 'fresh'), latest)).toBeNull()
  })

  it('adopts a copied catalog folder without a manifest, and refuses the default catalog folder', () => {
    const folder = join(dir, 'copied')
    mkdirSync(folder)
    const db = new Database(join(folder, 'catalog.sqlite'))
    migrate(db, loadMigrations())
    db.close()
    const r = inspectCatalogFolder(folder, latest)
    expect(r).toMatchObject({ adopted: true, schemaVersion: latest })
    expect(readManifest(folder)?.name).toBe('copied')
    expect(problemOf(() => inspectCatalogFolder(folder, latest, { defaultCatalogDir: folder }))).toBe('default-folder')
    expect(problemOf(() => inspectCatalogFolder(dir, latest, { defaultCatalogDir: folder }))).toBe('default-folder')
  })

  it('rejects SQLite databases of other apps', () => {
    const folder = join(dir, 'other')
    mkdirSync(folder)
    const db = new Database(join(folder, 'catalog.sqlite'))
    db.exec('CREATE TABLE photos (id INTEGER PRIMARY KEY)')
    db.pragma('user_version = 3')
    db.close()
    expect(problemOf(() => inspectCatalogFolder(folder, latest))).toBe('not-catalog')
  })
})

describe('catalog lock', () => {
  const NOW = 1_800_000_000_000
  const env = (o: Partial<LockEnv> = {}): LockEnv => ({ pid: 100, host: 'mac-a', bootedAt: NOW - 3_600_000, now: NOW, alive: () => true, ...o })

  it('acquires a free lock, re-acquires its own, and releases only its own', () => {
    expect(acquireLock(dir, { env: env() })).toEqual({ ok: true, tookOver: null })
    expect(readLock(dir).info).toMatchObject({ pid: 100, host: 'mac-a' })
    expect(acquireLock(dir, { env: env() })).toEqual({ ok: true, tookOver: null })
    releaseLock(dir, env({ pid: 200 }))
    expect(existsSync(join(dir, LOCK_FILE))).toBe(true)
    releaseLock(dir, env())
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false)
  })

  it('refuses a lock held by a running instance on this Mac, even with force', () => {
    acquireLock(dir, { env: env() })
    const r = acquireLock(dir, { env: env({ pid: 200 }), force: true })
    expect(r).toMatchObject({ ok: false, foreign: false, holder: { pid: 100 } })
  })

  it('takes over a stale lock: dead process, Mac restarted since, or a torn lock file', () => {
    acquireLock(dir, { env: env() })
    expect(acquireLock(dir, { env: env({ pid: 200, alive: (p) => p !== 100 }) })).toMatchObject({ ok: true, tookOver: { pid: 100 } })
    // Same pid after a reboot: a different process.
    expect(acquireLock(dir, { env: env({ bootedAt: NOW - 60_000, alive: () => true }) })).toMatchObject({ ok: true, tookOver: { pid: 200 } })
    writeFileSync(join(dir, LOCK_FILE), '{"pid": 1')
    expect(inspectLock(dir, env()).state).toBe('stale')
    expect(acquireLock(dir, { env: env({ pid: 300 }) })).toMatchObject({ ok: true, tookOver: null })
  })

  it('treats a lock from another Mac as held while its heartbeat is fresh; force or staleness take it over', () => {
    acquireLock(dir, { env: env({ host: 'mac-b' }) })
    expect(acquireLock(dir, { env: env() })).toMatchObject({ ok: false, foreign: true, holder: { host: 'mac-b' } })
    expect(acquireLock(dir, { env: env(), force: true })).toMatchObject({ ok: true, tookOver: { host: 'mac-b' } })
    acquireLock(dir, { env: env({ host: 'mac-b', pid: 7 }), force: true })
    const later = env({ now: NOW + STALE_FOREIGN_MS + 1 })
    expect(classifyLock(readLock(dir).info, false, later).state).toBe('stale')
    expect(acquireLock(dir, { env: later })).toMatchObject({ ok: true, tookOver: { host: 'mac-b' } })
  })

  it('refreshes the heartbeat only while it owns the lock', () => {
    acquireLock(dir, { env: env() })
    expect(touchLock(dir, env({ now: NOW + 60_000 }))).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), 'utf8'))).toMatchObject({ heartbeatAt: NOW + 60_000, startedAt: NOW })
    expect(touchLock(dir, env({ pid: 999 }))).toBe(false)
  })
})

describe('volumes', () => {
  const MAC = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
/dev/disk4s1 on /Volumes/My Photos (apfs, local, nodev, nosuid, journaled, noowners)
//ck@nas._smb._tcp.local/photos on /Volumes/photos (smbfs, nodev, nosuid, mounted by ck)`

  it('parses macOS and Linux mount tables and finds the volume of a path', () => {
    const mounts = parseMountTable(MAC)
    expect(mounts.map((m) => m.fsType)).toEqual(['apfs', 'apfs', 'apfs', 'smbfs'])
    expect(mountOf('/Volumes/My Photos/2024/a.jpg', mounts)?.mountPoint).toBe('/Volumes/My Photos')
    expect(mountOf('/Volumes/My Photos2', mounts)?.mountPoint).toBe('/')
    expect(mountOf('/Users/ck/Pictures', mounts)?.mountPoint).toBe('/')
    expect(isNetworkFs(mountOf('/Volumes/photos/x', mounts)!.fsType)).toBe(true)
    expect(parseMountTable('/dev/sdb1 on /media/ck/USB type exfat (rw,nosuid)')).toEqual([
      { device: '/dev/sdb1', mountPoint: '/media/ck/USB', fsType: 'exfat' }
    ])
  })

  it('reads the volume UUID and kind from diskutil plists', () => {
    const plist = `<plist><dict><key>Internal</key><false/><key>MountPoint</key><string>/Volumes/My Photos</string>
      <key>VolumeName</key><string>My &amp; Photos</string><key>VolumeUUID</key><string>ABCD-1234</string>
      <key>Stores</key><array><dict><key>VolumeUUID</key><string>NESTED</string></dict></array></dict></plist>`
    const info = parseDiskutilPlist(plist)
    expect(info).toMatchObject({ Internal: false, VolumeName: 'My & Photos', VolumeUUID: 'ABCD-1234' })
    expect(volumeKind('apfs', info)).toBe('removable')
    expect(volumeKind('apfs', { Internal: true, Ejectable: false })).toBe('internal')
    expect(volumeKind('smbfs', null)).toBe('network')
    expect(volumeKind('apfs', null)).toBe('unknown')
  })

  it('relative paths round-trip', () => {
    expect(relInside('/Volumes/T7', '/Volumes/T7/Photos/2024')).toBe('Photos/2024')
    expect(relInside('/Volumes/T7', '/Volumes/T7')).toBe('')
    expect(relInside('/Volumes/T7', '/Volumes/T70/x')).toBeNull()
    expect(joinRel('/Volumes/T7 1/Catalog.ckcatalog', '../Photos')).toBe(P('/Volumes/T7 1/Photos'))
    expect(joinRel('/Volumes/T7', '')).toBe(P('/Volumes/T7'))
    // A name that merely starts with two dots is inside; the parent is not.
    expect(relInside('/Volumes/T7', '/Volumes/T7/..old/x')).toBe('..old/x')
    expect(relInside('/Volumes/T7/a', '/Volumes/T7')).toBeNull()
  })
})

describe('portable library folders', () => {
  const vol = (o: Partial<VolumeInfo>): VolumeInfo => ({ mountPoint: '/Volumes/T7', uuid: 'U-1', label: 'T7', kind: 'removable', fsType: 'apfs', ...o })

  it('records the path on the disk and, next to a movable catalog on the same disk, relative to the catalog', () => {
    const catalog = { root: '/Volumes/T7/Catalogs/Family.ckcatalog', vol: vol({}) }
    expect(locationRecord('/Volumes/T7/Photos', vol({}), catalog)).toEqual({ volRelPath: 'Photos', catalogRelPath: '../../Photos' })
    // Another disk: matched by its own UUID only.
    expect(locationRecord('/Volumes/Archive/Old', vol({ mountPoint: '/Volumes/Archive', uuid: 'U-2' }), catalog)).toEqual({
      volRelPath: 'Old',
      catalogRelPath: null
    })
    // Default catalog (not movable): no catalog-relative path.
    expect(locationRecord('/Volumes/T7/Photos', vol({}), null).catalogRelPath).toBeNull()
    // No UUID (network share, other systems): nothing to match the disk by.
    expect(locationRecord('/Volumes/share/x', vol({ uuid: null, mountPoint: '/Volumes/share' }), null).volRelPath).toBeNull()
    expect(sameVolume(vol({ uuid: null }), vol({ uuid: null, mountPoint: '/Volumes/T7' }))).toBe(true)
    expect(sameVolume(vol({}), vol({ uuid: 'U-2' }))).toBe(false)
  })

  it('resolves a moved root next to the catalog first, then on its disk at the new mount point', () => {
    const row = { current_path: P('/Volumes/T7/Photos'), vol_rel_path: 'Photos', catalog_rel_path: '../../Photos', fs_uuid: 'U-1' }
    // The same disk mounted as "T7 1" on another Mac, with the catalog opened from there.
    expect(portableCandidates(row, { catalogRoot: '/Volumes/T7 1/Catalogs/Family.ckcatalog', mountOfVolume: '/Volumes/T7 1' })).toEqual([
      P('/Volumes/T7 1/Photos')
    ])
    // A clone of the disk (new UUID) holding catalog + photos, while the original disk is connected too.
    expect(portableCandidates(row, { catalogRoot: '/Volumes/Clone/Catalogs/Family.ckcatalog', mountOfVolume: '/Volumes/T7' })).toEqual([
      P('/Volumes/Clone/Photos')
    ])
    expect(portableCandidates(row, { catalogRoot: '/Volumes/Clone/Catalogs/Family.ckcatalog', mountOfVolume: '/Volumes/T7 2' })).toEqual([
      P('/Volumes/Clone/Photos'),
      P('/Volumes/T7 2/Photos')
    ])
    // Default catalog: only the disk identity helps; disk not connected: nothing to try.
    expect(portableCandidates(row, { catalogRoot: null, mountOfVolume: null })).toEqual([])
    expect(portableCandidates({ ...row, fs_uuid: null }, { catalogRoot: null, mountOfVolume: '/Volumes/X' })).toEqual([])
  })
})
