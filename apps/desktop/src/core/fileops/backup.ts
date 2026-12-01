import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { BackupDTO, BackupLocationDTO, RestoreStatusDTO } from '@shared/contract/fileops'
import { core } from '../ctx'
import { loadMigrations } from '../db'
import { setting } from '../settings'
import { log } from '../../node/log'
import { BACKUP_NAME, RESTORE_MARKER, RESTORE_RESULT, RestoreMarkerSchema, RestoreResultSchema, stamp, validateBackup } from './restore'

/**
 * Catalog backups (LIB-11): `VACUUM INTO <folder>/catalog-<ts>.sqlite` on demand and on a schedule (keep N), into the
 * app's backups folder or a user-chosen one (e.g. an external drive). Restore writes a marker that `openCatalog`
 * applies on the next start; backups from elsewhere (the chosen folder, or any file picked in the restore dialog) are
 * validated and copied into the app's backups folder first. The catalog carries the renderer's device preferences
 * (`device_prefs`), so a backup restores theme, accent and layout too. Vectors and thumbnails are derived data and
 * are not part of backups.
 */

/** Backups this module creates (and prunes); pre-migration / before-restore copies are listed but never pruned. */
const OWN = /^catalog-\d{8}-\d{6}(-\d+)?\.sqlite$/

/** The catalog's own folder: pre-migration and before-restore copies, staged restores, and backups by default. */
const appBackupDir = () => core.env.backupDir ?? join(core.env.userData, 'backups')

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

const customFolder = (): string | null => core.sql.val<string>('SELECT path FROM backup_target WHERE id = 1') ?? null

export function backupLocation(): BackupLocationDTO {
  const custom = customFolder()
  const available = !custom || isDir(custom)
  return { path: custom && available ? custom : appBackupDir(), custom, available }
}

/** `token` from a folder picked in the native dialog; null = back to the app's backups folder. */
export async function setBackupLocation(token: string | null): Promise<BackupLocationDTO> {
  if (token === null) core.sql.q('DELETE FROM backup_target').run()
  else {
    const path = await core.main.call<string | null>('main.resolvePathToken', { token })
    if (!path) throw new RpcError('PERMISSION', t('core.fileops.backupFolderExpired'))
    if (!isDir(path)) throw new RpcError('VALIDATION', t('core.fileops.notAFolder'))
    try {
      accessSync(path, constants.W_OK)
    } catch {
      throw new RpcError('PERMISSION', t('core.fileops.backupCantWrite', { path }))
    }
    core.sql.q('INSERT OR REPLACE INTO backup_target(id, path, set_at) VALUES (1, ?, ?)').run(path, Date.now())
    log.info('backup folder set', { path })
  }
  core.emit('fileops.changed', {})
  return backupLocation()
}

function kindOf(name: string): BackupDTO['kind'] {
  if (OWN.test(name)) return 'manual'
  if (name.startsWith('catalog-pre-')) return 'pre-migration'
  if (name.startsWith('catalog-before-restore-')) return 'before-restore'
  if (name.startsWith('catalog-imported-')) return 'imported'
  return 'other'
}

/** Folders listed: the app's, plus the chosen one when it is reachable. */
function folders(): { dir: string; custom: boolean }[] {
  const out = [{ dir: appBackupDir(), custom: false }]
  const custom = customFolder()
  if (custom && custom !== appBackupDir() && isDir(custom)) out.push({ dir: custom, custom: true })
  return out
}

export function listBackups(): BackupDTO[] {
  const out: BackupDTO[] = []
  for (const { dir, custom } of folders()) {
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      if (!BACKUP_NAME.test(name)) continue
      try {
        const s = statSync(join(dir, name))
        out.push({ name, bytes: s.size, createdAt: s.mtimeMs, kind: kindOf(name), inCustomFolder: custom })
      } catch {
        // Vanished between readdir and stat (deleted/pruned concurrently): not listed.
      }
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/** Full path of a listed backup (the chosen folder wins on a name clash). */
function findBackup(name: string): string | null {
  if (!BACKUP_NAME.test(name)) return null
  for (const { dir } of folders().reverse()) {
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
  return null
}

function prune(keep: number): void {
  const own = listBackups().filter((b) => b.kind === 'manual')
  for (const b of own.slice(keep)) {
    const file = findBackup(b.name)
    if (file) rmSync(file, { force: true })
    log.info('pruned catalog backup', { name: b.name })
  }
}

let backingUp = false

export function backupNow(): BackupDTO {
  if (backingUp) throw new RpcError('CONFLICT', t('core.fileops.backupRunning'))
  backingUp = true
  try {
    const loc = backupLocation()
    if (!loc.available) log.warn('backup folder unavailable; writing to the app folder', { custom: loc.custom })
    const dir = loc.path
    mkdirSync(dir, { recursive: true })
    let name = `catalog-${stamp()}.sqlite`
    for (let i = 2; existsSync(join(dir, name)); i++) name = `catalog-${stamp()}-${i}.sqlite`
    const tmp = join(dir, `.${name}.partial`)
    rmSync(tmp, { force: true })
    core.emit('fileops.progress', { op: 'backup', done: 0, total: 1, message: t('core.fileops.backingUp') })
    core.sql.db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`)
    renameSync(tmp, join(dir, name))
    prune(setting('backup.keep'))
    const s = statSync(join(dir, name))
    core.emit('fileops.progress', { op: 'backup', done: 1, total: 1, message: t('core.fileops.backupFinished') })
    core.emit('fileops.changed', {})
    log.info('catalog backup written', { dir, name, bytes: s.size })
    return { name, bytes: s.size, createdAt: s.mtimeMs, kind: 'manual', inCustomFolder: dir !== appBackupDir() }
  } finally {
    backingUp = false
  }
}

export function deleteBackup(name: string): void {
  const file = findBackup(name)
  if (!file) throw new RpcError('NOT_FOUND', t('core.fileops.backupNotFound'))
  rmSync(file, { force: true })
  core.emit('fileops.changed', {})
}

const markerPath = () => join(core.env.catalogDir, RESTORE_MARKER)

/** Reads and validates a small JSON state file; null when absent or malformed. */
function readJson<T>(file: string, schema: z.ZodType<T>): T | null {
  if (!existsSync(file)) return null
  try {
    const r = schema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
    return r.success ? r.data : null
  } catch {
    // Unreadable/corrupt state file: treated as absent (documented above).
    return null
  }
}

export function restoreStatus(): RestoreStatusDTO {
  return {
    pending: readJson(markerPath(), RestoreMarkerSchema)?.file ?? null,
    last: readJson(join(core.env.catalogDir, RESTORE_RESULT), RestoreResultSchema)
  }
}

function validateOrThrow(file: string, label: string): void {
  try {
    validateBackup(file, loadMigrations().at(-1)?.version ?? 0)
  } catch (e) {
    throw new RpcError('VALIDATION', t('core.fileops.cantRestore', { name: label, error: e instanceof Error ? e.message : String(e) }))
  }
}

/** Marks `name` (a file in the app's backups folder) for restore at the next start. */
function schedule(name: string): RestoreStatusDTO {
  writeFileSync(markerPath(), JSON.stringify({ file: name, requestedAt: Date.now() }))
  log.info('catalog restore scheduled', { name })
  return restoreStatus()
}

/** Copies a validated backup from elsewhere into the app's backups folder (the restore step only reads from there). */
function stage(src: string): string {
  const dir = appBackupDir()
  mkdirSync(dir, { recursive: true })
  let name = `catalog-imported-${stamp()}.sqlite`
  for (let i = 2; existsSync(join(dir, name)); i++) name = `catalog-imported-${stamp()}-${i}.sqlite`
  const tmp = join(dir, `.${name}.partial`)
  copyFileSync(src, tmp)
  renameSync(tmp, join(dir, name))
  core.emit('fileops.changed', {})
  return name
}

/** Schedule a restore for the next start (validated now so the user isn't surprised after restarting). */
export function requestRestore(name: string): RestoreStatusDTO {
  const file = findBackup(name)
  if (!file) throw new RpcError('NOT_FOUND', t('core.fileops.backupNotFound'))
  validateOrThrow(file, name)
  return schedule(file === join(appBackupDir(), name) ? name : stage(file))
}

/** Restore from any backup file (another disk, another Mac): validated, copied in, applied at the next start. */
export async function restoreFromFile(token: string): Promise<RestoreStatusDTO> {
  const path = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!path) throw new RpcError('PERMISSION', t('core.fileops.backupFileExpired'))
  try {
    if (!statSync(path).isFile()) throw new Error('not a file')
  } catch {
    throw new RpcError('VALIDATION', t('core.fileops.chooseBackupFile'))
  }
  validateOrThrow(path, path.split('/').pop() ?? path)
  return schedule(stage(path))
}

export function cancelRestore(): RestoreStatusDTO {
  rmSync(markerPath(), { force: true })
  return restoreStatus()
}

const INTERVAL = { daily: 86400000, weekly: 7 * 86400000 } as const

/** Called on idle ticks: writes a scheduled backup when the newest own backup is older than the interval. */
export function maybeScheduledBackup(): void {
  const every = setting('backup.schedule')
  if (every === 'off' || backingUp) return
  const newest = listBackups().find((b) => b.kind === 'manual')
  if (newest && Date.now() - newest.createdAt < INTERVAL[every]) return
  try {
    backupNow()
  } catch (err) {
    log.warn('scheduled backup failed', String(err))
  }
}

/** Device preferences mirrored from the renderer (the catalog copy is what backups carry). */
export function devicePrefs(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of core.sql.all<{ key: string; value: string }>('SELECT key, value FROM device_prefs')) out[r.key] = r.value
  return out
}

export function setDevicePrefs(prefs: Record<string, string>): void {
  const now = Date.now()
  core.sql.tx(() => {
    core.sql.q('DELETE FROM device_prefs').run()
    const ins = core.sql.q('INSERT INTO device_prefs(key, value, updated_at) VALUES (?, ?, ?)')
    for (const [k, v] of Object.entries(prefs)) ins.run(k, v, now)
  })
}
