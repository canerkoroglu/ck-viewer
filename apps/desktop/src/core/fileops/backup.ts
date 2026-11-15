import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { RpcError } from '@shared/rpc'
import type { BackupDTO, RestoreStatusDTO } from '@shared/contract/fileops'
import { core } from '../ctx'
import { loadMigrations } from '../db'
import { setting } from '../settings'
import { log } from '../../node/log'
import { BACKUP_NAME, RESTORE_MARKER, RESTORE_RESULT, RestoreMarkerSchema, RestoreResultSchema, stamp, validateBackup } from './restore'

/**
 * Catalog backups (LIB-11): `VACUUM INTO backups/catalog-<ts>.sqlite` on demand and on a schedule (keep N).
 * Restore writes a marker that `openCatalog` applies on the next start. Vectors and thumbnails are derived data
 * and are not part of backups.
 */

/** Backups this module creates (and prunes); pre-migration / before-restore copies are listed but never pruned. */
const OWN = /^catalog-\d{8}-\d{6}(-\d+)?\.sqlite$/

const backupDir = () => join(core.env.userData, 'backups')

function kindOf(name: string): BackupDTO['kind'] {
  if (OWN.test(name)) return 'manual'
  if (name.startsWith('catalog-pre-')) return 'pre-migration'
  if (name.startsWith('catalog-before-restore-')) return 'before-restore'
  return 'other'
}

export function listBackups(): BackupDTO[] {
  const dir = backupDir()
  if (!existsSync(dir)) return []
  const out: BackupDTO[] = []
  for (const name of readdirSync(dir)) {
    if (!BACKUP_NAME.test(name)) continue
    try {
      const s = statSync(join(dir, name))
      out.push({ name, bytes: s.size, createdAt: s.mtimeMs, kind: kindOf(name) })
    } catch {
      // Vanished between readdir and stat (deleted/pruned concurrently): not listed.
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

function prune(keep: number): void {
  const own = listBackups().filter((b) => b.kind === 'manual')
  for (const b of own.slice(keep)) {
    rmSync(join(backupDir(), b.name), { force: true })
    log.info('pruned catalog backup', { name: b.name })
  }
}

let backingUp = false

export function backupNow(): BackupDTO {
  if (backingUp) throw new RpcError('CONFLICT', 'A backup is already running')
  backingUp = true
  try {
    const dir = backupDir()
    mkdirSync(dir, { recursive: true })
    let name = `catalog-${stamp()}.sqlite`
    for (let i = 2; existsSync(join(dir, name)); i++) name = `catalog-${stamp()}-${i}.sqlite`
    const tmp = join(dir, `.${name}.partial`)
    rmSync(tmp, { force: true })
    core.emit('fileops.progress', { op: 'backup', done: 0, total: 1, message: 'Backing up catalog…' })
    core.sql.db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`)
    renameSync(tmp, join(dir, name))
    prune(setting('backup.keep'))
    const s = statSync(join(dir, name))
    core.emit('fileops.progress', { op: 'backup', done: 1, total: 1, message: 'Backup finished' })
    core.emit('fileops.changed', {})
    log.info('catalog backup written', { name, bytes: s.size })
    return { name, bytes: s.size, createdAt: s.mtimeMs, kind: 'manual' }
  } finally {
    backingUp = false
  }
}

export function deleteBackup(name: string): void {
  const file = join(backupDir(), name)
  if (!BACKUP_NAME.test(name) || !existsSync(file)) throw new RpcError('NOT_FOUND', 'Backup not found')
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

/** Schedule a restore for the next start (validated now so the user isn't surprised after restarting). */
export function requestRestore(name: string): RestoreStatusDTO {
  const file = join(backupDir(), name)
  if (!BACKUP_NAME.test(name) || !existsSync(file)) throw new RpcError('NOT_FOUND', 'Backup not found')
  try {
    validateBackup(file, loadMigrations().at(-1)?.version ?? 0)
  } catch (e) {
    throw new RpcError('VALIDATION', `Can't restore ${name}: ${e instanceof Error ? e.message : String(e)}`)
  }
  writeFileSync(markerPath(), JSON.stringify({ file: name, requestedAt: Date.now() }))
  log.info('catalog restore scheduled', { name })
  return restoreStatus()
}

export function cancelRestore(): RestoreStatusDTO {
  rmSync(markerPath(), { force: true })
  return restoreStatus()
}

const INTERVAL = { daily: 86400000, weekly: 7 * 86400000 } as const

/** Called on idle ticks: writes a scheduled backup when the newest own backup is older than the interval. */
export function maybeScheduledBackup(): void {
  const schedule = setting('backup.schedule')
  if (schedule === 'off' || backingUp) return
  const newest = listBackups().find((b) => b.kind === 'manual')
  if (newest && Date.now() - newest.createdAt < INTERVAL[schedule]) return
  try {
    backupNow()
  } catch (err) {
    log.warn('scheduled backup failed', String(err))
  }
}
