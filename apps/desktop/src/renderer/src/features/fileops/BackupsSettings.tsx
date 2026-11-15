import { useCallback, useEffect, useState } from 'react'
import { Database, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import type { Settings } from '@shared/contract'
import type { BackupDTO, FileOpsBatchDTO, RestoreStatusDTO } from '@shared/contract/fileops'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, IconButton, Input, cx } from '../../components/ui'
import { Field, Select, fmtDate } from './form'
import { undoRenameBatch } from './RenameSheet'

/** Settings › Backups & File Operations (LIB-11 backups/restore, LIB-08 rename history with undo). */

const KIND_LABEL: Record<BackupDTO['kind'], string> = {
  manual: 'Backup',
  'pre-migration': 'Before upgrade',
  'before-restore': 'Before restore',
  other: 'Other'
}

const STATE_LABEL: Record<string, string> = {
  applied: 'Done',
  partial: 'Partly done',
  failed: 'Failed',
  undone: 'Undone',
  planned: 'Planned',
  applying: 'Interrupted',
  committing: 'Interrupted',
  undoing: 'Undo interrupted',
  undo_committing: 'Undo interrupted'
}

export function BackupsSettings() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [backups, setBackups] = useState<BackupDTO[]>([])
  const [status, setStatus] = useState<RestoreStatusDTO | null>(null)
  const [batches, setBatches] = useState<FileOpsBatchDTO[]>([])
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)

  const refresh = useCallback(() => {
    void rpc('fileops.backups', {}).then(setBackups).catch(logged('fileops.backups'))
    void rpc('fileops.restoreStatus', {}).then(setStatus).catch(logged('fileops.restoreStatus'))
    void rpc('fileops.batches', { limit: 30 }).then(setBatches).catch(logged('fileops.batches'))
  }, [])
  useEffect(() => {
    void rpc('settings.getAll', {}).then(setSettings).catch(logged('fileops.settings'))
    refresh()
    return onEvent('fileops.changed', refresh)
  }, [refresh])

  const setKey = async (key: 'backup.schedule' | 'backup.keep', value: unknown) => {
    try {
      setSettings(await rpc('settings.set', { key, value }))
    } catch (e) {
      toastError(e, 'fileops.settings')
    }
  }

  const backupNow = async () => {
    setBusy(true)
    try {
      const b = await rpc('fileops.backupNow', {})
      toast(`Catalog backed up (${fmtBytes(b.bytes)})`, 'success')
    } catch (e) {
      toastError(e, 'fileops.backupNow')
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const restore = async (b: BackupDTO) => {
    const ok = await native('dialog.confirm', {
      message: `Restore the catalog from ${fmtDate(b.createdAt)}?`,
      detail:
        'Ratings, tags, people, albums and settings return to that point. Changes made since then are kept in a separate “before restore” backup, so this can be reversed.\n\nOriginal files are not touched. Thumbnails and AI indexes are rebuilt as needed. The restore happens the next time CK Viewer starts.',
      buttons: ['Restore on Next Start', 'Cancel'],
      destructive: true
    })
    if (ok !== 0) return
    try {
      setStatus(await rpc('fileops.restoreBackup', { name: b.name }))
      await native('dialog.confirm', {
        message: 'Restart CK Viewer to finish restoring',
        detail: `The catalog will be replaced with ${b.name} when the app starts again. Quit and reopen CK Viewer now, or cancel the restore in Settings.`,
        buttons: ['OK']
      })
    } catch (e) {
      toastError(e, 'fileops.restoreBackup')
    }
  }

  const remove = async (b: BackupDTO) => {
    const ok = await native('dialog.confirm', {
      message: `Delete backup ${b.name}?`,
      detail: `${fmtBytes(b.bytes)} · ${fmtDate(b.createdAt)}`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok !== 0) return
    try {
      await rpc('fileops.deleteBackup', { name: b.name })
    } catch (e) {
      toastError(e, 'fileops.deleteBackup')
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <div className="mb-2 flex items-center gap-2">
          <Database size={14} className="text-muted" />
          <h3 className="flex-1 text-[13px] font-semibold">Catalog backups</h3>
          <Button size="sm" disabled={busy} onClick={() => void backupNow()}>
            {busy ? 'Backing up…' : 'Back Up Now'}
          </Button>
        </div>
        <p className="mb-3 text-xs text-muted">
          Backups contain the whole catalog: ratings, tags, people and face assignments, albums and settings. Thumbnails and AI vectors are rebuilt from your
          photos and are not included.
        </p>
        {settings && (
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Field label="Automatic backups">
              <Select className="w-full" value={settings['backup.schedule']} onChange={(e) => void setKey('backup.schedule', e.target.value)}>
                <option value="off">Off</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </Select>
            </Field>
            <Field label="Keep the newest">
              <Input
                type="number"
                min={1}
                max={50}
                className="w-full"
                value={settings['backup.keep']}
                onChange={(e) => void setKey('backup.keep', Math.max(1, Math.min(50, Math.floor(Number(e.target.value) || 1))))}
              />
            </Field>
          </div>
        )}
        {status?.pending && (
          <div className="mb-2 flex items-center gap-2 rounded-md border border-warn/50 bg-warn/10 px-3 py-2 text-xs">
            <span className="flex-1">Restore of {status.pending} is pending — restart CK Viewer to apply it.</span>
            <Button
              size="sm"
              onClick={() =>
                void rpc('fileops.cancelRestore', {})
                  .then(setStatus)
                  .catch((e: unknown) => toastError(e, 'fileops.cancelRestore'))
              }
            >
              Cancel Restore
            </Button>
          </div>
        )}
        {status?.last && !status.pending && (
          <div className={cx('mb-2 rounded-md border px-3 py-2 text-xs', status.last.ok ? 'border-line text-muted' : 'border-err/50 text-err')}>
            {status.last.ok
              ? `Restored ${status.last.file} on ${fmtDate(status.last.at)}${status.last.savedAs ? `; the previous catalog was saved as ${status.last.savedAs}` : ''}.`
              : `Restore of ${status.last.file} failed: ${status.last.error ?? 'unknown error'}. The current catalog was kept.`}
          </div>
        )}
        <div className="rounded-md border border-line">
          {backups.length === 0 && <div className="px-3 py-2 text-xs text-faint">No backups yet.</div>}
          {backups.map((b) => (
            <div key={b.name} className="flex items-center gap-2 border-b border-line/50 px-3 py-1 last:border-b-0">
              <span className="w-36 text-[12px]">{fmtDate(b.createdAt)}</span>
              <span className="w-24 text-[11px] text-muted">{KIND_LABEL[b.kind]}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={b.name}>
                {b.name}
              </span>
              <span className="w-16 text-right text-[11px] text-muted">{fmtBytes(b.bytes)}</span>
              <IconButton label="Restore this backup" onClick={() => void restore(b)}>
                <RotateCcw size={13} />
              </IconButton>
              <IconButton label="Delete backup" onClick={() => void remove(b)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 className="mb-2 text-[13px] font-semibold">File operation history</h3>
        <p className="mb-2 text-xs text-muted">Every rename is journaled; undo restores the previous names of the files and their XMP sidecars.</p>
        <div className="rounded-md border border-line">
          {batches.length === 0 && <div className="px-3 py-2 text-xs text-faint">No file operations yet.</div>}
          {batches.map((b) => (
            <div key={b.id} className="flex items-center gap-2 border-b border-line/50 px-3 py-1.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="text-[12px]">
                  {b.label} <span className="text-muted">· {STATE_LABEL[b.state] ?? b.state}</span>
                </div>
                <div className="truncate font-mono text-[11px] text-faint" title={b.error ?? undefined}>
                  {fmtDate(b.createdAt)} · {b.samples.map((s) => `${s.from} → ${s.to}`).join(', ')}
                </div>
              </div>
              {b.canUndo && (
                <Button size="sm" onClick={() => void undoRenameBatch(b.id)}>
                  <Undo2 size={12} /> Undo
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
