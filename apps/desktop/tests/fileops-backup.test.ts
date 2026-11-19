import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { openCatalog } from '../src/core/db'
import {
  backupLocation,
  backupNow,
  devicePrefs,
  listBackups,
  restoreFromFile,
  restoreStatus,
  setBackupLocation,
  setDevicePrefs
} from '../src/core/fileops/backup'

/** LIB-11: back up into a chosen folder, then restore from that file (as if picked on another Mac) on the next start. */

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

let tmp: string
let external: string
/** Path tokens main would hand out for dialog picks (single-use there; reusable here). */
const tokens = new Map<string, string>()
const token = (path: string) => {
  const t = `tok${tokens.size.toString().padStart(8, '0')}`
  tokens.set(t, path)
  return t
}

const open = () => openCatalog(core.env.catalogDir, join(core.env.userData, 'backups'), core.env.cacheDir)
const uuids = () => core.sql.col<string>('SELECT uuid FROM photos ORDER BY uuid')
const addPhoto = (uuid: string) =>
  core.sql.q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', 0, 0)`).run(uuid)

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-backup-'))
  const userData = join(tmp, 'profile')
  external = join(tmp, 'external-drive')
  mkdirSync(external)
  core.env = {
    userData,
    resources: tmp,
    catalogDir: join(userData, 'catalog'),
    cacheDir: join(userData, 'cache'),
    modelsDir: join(userData, 'models'),
    logsDir: join(userData, 'logs'),
    dev: false
  }
  core.sql = open()
  const [coreEnd, mainEnd] = pair()
  // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
  new RpcPeer(mainEnd, { 'main.resolvePathToken': ({ token: t }: { token: string }) => tokens.get(t) ?? null })
  core.main.set(new RpcPeer(coreEnd, {}))
})
afterAll(() => {
  core.sql.db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('backup to a chosen folder and restore from a file', () => {
  it('round-trips the catalog and device preferences', async () => {
    addPhoto('a')
    setDevicePrefs({ 'ck.theme': 'light', 'ck.accent': '#ff9500' })

    const loc = await setBackupLocation(token(external))
    expect(loc).toEqual({ path: external, custom: external, available: true })
    const b = backupNow()
    expect(b.inCustomFolder).toBe(true)
    expect(existsSync(join(external, b.name))).toBe(true)
    expect(listBackups().find((x) => x.name === b.name)?.inCustomFolder).toBe(true)

    // Changes after the backup, then "restore from file" with the backup picked in the file dialog.
    addPhoto('b')
    setDevicePrefs({ 'ck.theme': 'dark' })
    const st = await restoreFromFile(token(join(external, b.name)))
    expect(st.pending).toMatch(/^catalog-imported-\d{8}-\d{6}\.sqlite$/)
    expect(readdirSync(join(core.env.userData, 'backups'))).toContain(st.pending)

    // Next start: the pending restore is applied before migrations.
    core.sql.db.close()
    core.sql = open()
    expect(uuids()).toEqual(['a'])
    expect(devicePrefs()).toEqual({ 'ck.theme': 'light', 'ck.accent': '#ff9500' })
    const after = restoreStatus()
    expect(after.pending).toBeNull()
    expect(after.last?.ok).toBe(true)
    // The catalog from before the restore is kept as a backup.
    expect(listBackups().some((x) => x.kind === 'before-restore')).toBe(true)
  })

  it('rejects files that are not catalog backups', async () => {
    const junk = join(tmp, 'notes.sqlite')
    writeFileSync(junk, 'not a database')
    await expect(restoreFromFile(token(junk))).rejects.toThrow(/not a CK Viewer catalog/)
    expect(restoreStatus().pending).toBeNull()
  })

  it('rejects another app’s SQLite database that has a photos table but no CK schema version', async () => {
    const foreign = join(tmp, 'other-app.sqlite')
    const db = new Database(foreign)
    db.exec('CREATE TABLE photos (id INTEGER PRIMARY KEY, path TEXT)')
    db.close()
    await expect(restoreFromFile(token(foreign))).rejects.toThrow(/not a CK Viewer catalog/)
    expect(restoreStatus().pending).toBeNull()
  })

  it('falls back to the app folder while the chosen folder is unreachable', () => {
    rmSync(external, { recursive: true, force: true })
    const loc = backupLocation()
    expect(loc.available).toBe(false)
    expect(loc.path).toBe(join(core.env.userData, 'backups'))
    expect(backupNow().inCustomFolder).toBe(false)
  })
})
