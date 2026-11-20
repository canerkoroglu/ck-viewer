import Database from 'better-sqlite3'
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { t } from '@shared/i18n'
import { log } from '../../node/log'

/**
 * Catalog restore (LIB-11), part two: runs synchronously at the top of `openCatalog`, before migrations.
 * `restore-pending.json` (written by fileops.restoreBackup) names a backup in the backups folder; the current
 * catalog is preserved as `catalog-before-restore-<ts>.sqlite`, the backup is swapped in, and derived thumbnail
 * caches are cleared (photo ids may differ). Older backups are then migrated forward as usual.
 */

export const RESTORE_MARKER = 'restore-pending.json'
export const RESTORE_RESULT = 'restore-result.json'
export const BACKUP_NAME = /^catalog-[A-Za-z0-9._-]+\.sqlite$/

export const RestoreMarkerSchema = z.object({ file: z.string().regex(BACKUP_NAME), requestedAt: z.number() })
export const RestoreResultSchema = z.object({
  ok: z.boolean(),
  file: z.string(),
  at: z.number(),
  savedAs: z.string().nullable(),
  error: z.string().optional()
})
export type RestoreResult = z.output<typeof RestoreResultSchema>

export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)

function quickCheck(path: string): number {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    let qc: unknown
    try {
      qc = db.pragma('quick_check', { simple: true })
    } catch (err) {
      // e.g. SQLITE_NOTADB for an arbitrary file picked in the restore dialog.
      throw new Error(t('core.fileops.notBackup', { error: err instanceof Error ? err.message : String(err) }), { cause: err })
    }
    if (qc !== 'ok') throw new Error(t('core.fileops.integrityFailed', { result: String(qc) }))
    // `photos` alone is common to other apps' databases; `processing_state` is CK's own (0001_init).
    const tables = db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('photos', 'processing_state')`).get() as {
      n: number
    }
    if (tables.n < 2) throw new Error(t('core.fileops.notCatalog'))
    // `pragma(…, { simple: true })` is typed unknown; user_version is always an integer.
    return db.pragma('user_version', { simple: true }) as number
  } finally {
    db.close()
  }
}

/** Validates a backup file for restore; returns its schema version. Throws with a user-facing message. */
export function validateBackup(path: string, latestVersion: number): number {
  const v = quickCheck(path)
  // v0 would replay every migration over existing tables on the next start and leave Core without a catalog.
  if (v < 1) throw new Error(t('core.fileops.notBackupNoVersion'))
  if (v > latestVersion) throw new Error(t('core.fileops.backupNewer', { version: String(v), latest: String(latestVersion) }))
  return v
}

function clearThumbs(cacheDir: string): void {
  const file = join(cacheDir, 'thumbs.sqlite')
  if (!existsSync(file)) return
  const db = new Database(file)
  try {
    for (const table of ['thumbnails', 'previews', 'face_crops']) {
      try {
        db.exec(`DELETE FROM ${table}`)
      } catch {
        // Table not created yet (older cache schema): nothing to clear.
      }
    }
  } finally {
    db.close()
  }
}

/**
 * Swaps a pending backup in. Never throws: on failure the current catalog stays and the result says why.
 * `cacheDir` holds thumbs.sqlite, whose derived rows are cleared (photo ids may differ).
 */
export function applyPendingRestore(catalogDir: string, backupDir: string, latestVersion: number, cacheDir: string): RestoreResult | null {
  const marker = join(catalogDir, RESTORE_MARKER)
  if (!existsSync(marker)) return null
  let result: RestoreResult = { ok: false, file: '', at: Date.now(), savedAs: null }
  try {
    const raw: unknown = JSON.parse(readFileSync(marker, 'utf8'))
    result.file = raw && typeof raw === 'object' && 'file' in raw && typeof raw.file === 'string' ? raw.file : ''
    const parsed = RestoreMarkerSchema.safeParse(raw)
    if (!parsed.success) throw new Error(t('core.fileops.invalidRestoreRequest'))
    const { file } = parsed.data
    const src = join(backupDir, file)
    if (!existsSync(src)) throw new Error(t('core.fileops.backupFileMissing'))
    validateBackup(src, latestVersion)

    const cur = join(catalogDir, 'catalog.sqlite')
    if (existsSync(cur)) {
      const savedAs = `catalog-before-restore-${stamp()}.sqlite`
      const target = join(backupDir, savedAs)
      try {
        const db = new Database(cur)
        try {
          db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
        } finally {
          db.close()
        }
      } catch (err) {
        // Damaged catalogs may not vacuum; keep a raw copy instead (WAL folded in by the next open of the copy).
        log.warn('vacuum before restore failed; copying raw files', String(err))
        copyFileSync(cur, target)
        if (existsSync(`${cur}-wal`)) copyFileSync(`${cur}-wal`, `${target}-wal`)
      }
      result.savedAs = savedAs
      for (const f of [cur, `${cur}-wal`, `${cur}-shm`]) rmSync(f, { force: true })
    }
    const tmp = join(catalogDir, 'catalog.sqlite.restoring')
    copyFileSync(src, tmp)
    renameSync(tmp, cur)
    clearThumbs(cacheDir)
    result = { ...result, ok: true }
    log.info('catalog restored from backup', { file, savedAs: result.savedAs })
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err)
    log.error('catalog restore failed', result.error)
  }
  rmSync(marker, { force: true })
  writeFileSync(join(catalogDir, RESTORE_RESULT), JSON.stringify(result))
  return result
}
