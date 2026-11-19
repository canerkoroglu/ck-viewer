import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { log } from '../../node/log'
import { notifyChanged } from '../tasks/media-tasks'
import { recoverBatches } from '../fileops/journal'
import { applyRename, previewRename } from '../fileops/rename'
import { listBatches, undoBatch } from '../fileops/batches'
import { applyOrganize, organizeIds, previewOrganize } from '../fileops/organize'
import { cancelExport, exportInfo, runExport } from '../fileops/export'
import {
  backupLocation,
  backupNow,
  cancelRestore,
  deleteBackup,
  devicePrefs,
  listBackups,
  maybeScheduledBackup,
  requestRestore,
  restoreFromFile,
  restoreStatus,
  setBackupLocation,
  setDevicePrefs
} from '../fileops/backup'

/** Batch rename, organize into folders, export, catalog backup/restore — feature module (handlers + init). */
export const handlers: HandlerModule = {
  'fileops.renamePreview': ({ sel, options, limit }) => previewRename(resolveSelection(sel), options, limit),
  'fileops.rename': ({ sel, options }) => applyRename(resolveSelection(sel), options),
  'fileops.batches': ({ limit }) => listBatches(limit),
  'fileops.undoBatch': ({ batchId }) => undoBatch(batchId),
  'fileops.organizePreview': ({ scope, options, limit }) => previewOrganize(organizeIds(scope), options, limit),
  'fileops.organize': ({ scope, options }) => applyOrganize(organizeIds(scope), options),
  'fileops.exportInfo': ({ sel }) => exportInfo(resolveSelection(sel)),
  'fileops.export': ({ sel, destToken, options }) => runExport(resolveSelection(sel), destToken, options),
  'fileops.cancelExport': () => cancelExport(),
  'fileops.backups': () => listBackups(),
  'fileops.backupNow': () => backupNow(),
  'fileops.deleteBackup': ({ name }) => deleteBackup(name),
  'fileops.restoreBackup': ({ name }) => requestRestore(name),
  'fileops.cancelRestore': () => cancelRestore(),
  'fileops.restoreStatus': () => restoreStatus(),
  'fileops.backupLocation': () => backupLocation(),
  'fileops.setBackupLocation': ({ token }) => setBackupLocation(token),
  'fileops.restoreFromFile': ({ token }) => restoreFromFile(token),
  'fileops.devicePrefs': () => devicePrefs(),
  'fileops.setDevicePrefs': ({ prefs }) => setDevicePrefs(prefs)
}

export function init(): void {
  // Crash recovery for renames/moves interrupted by a quit/crash/power loss (before watchers and scans start).
  try {
    const r = recoverBatches(core.sql.db)
    if (r.batches.length) {
      log.warn('recovered interrupted file operations', r)
      notifyChanged(r.photoIds)
    }
  } catch (err) {
    log.error('file operation recovery failed', err)
  }
  core.hooks.on('idle.tick', () => maybeScheduledBackup())
}
