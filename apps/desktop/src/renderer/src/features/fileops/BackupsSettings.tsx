import { useCallback, useEffect, useState } from 'react'
import { Database, FileInput, FolderOpen, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import type { Settings } from '@shared/contract'
import { t, type MessageKey } from '@shared/i18n'
import type { BackupDTO, BackupLocationDTO, FileOpsBatchDTO, RestoreStatusDTO } from '@shared/contract/fileops'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, IconButton, Input, cx } from '../../components/ui'
import { Field, Select, fmtDate } from './form'
import { undoFileBatch } from './undo'
import { pushDevicePrefs } from './devicePrefs'

/** Settings › Backups & File Operations (LIB-11 backups/restore, LIB-08/LIB-09 rename and organize history with undo). */

const KIND_LABEL: Record<BackupDTO['kind'], MessageKey> = {
  manual: 'fileops.backups.kind.manual',
  'pre-migration': 'fileops.backups.kind.preMigration',
  'before-restore': 'fileops.backups.kind.beforeRestore',
  imported: 'fileops.backups.kind.imported',
  other: 'fileops.backups.kind.other'
}

const STATE_LABEL: Record<string, MessageKey> = {
  applied: 'fileops.backups.state.applied',
  partial: 'fileops.backups.state.partial',
  failed: 'fileops.backups.state.failed',
  undone: 'fileops.backups.state.undone',
  planned: 'fileops.backups.state.planned',
  applying: 'fileops.backups.state.interrupted',
  committing: 'fileops.backups.state.interrupted',
  undoing: 'fileops.backups.state.undoInterrupted',
  undo_committing: 'fileops.backups.state.undoInterrupted'
}

export function BackupsSettings() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [backups, setBackups] = useState<BackupDTO[]>([])
  const [status, setStatus] = useState<RestoreStatusDTO | null>(null)
  const [location, setLocation] = useState<BackupLocationDTO | null>(null)
  const [batches, setBatches] = useState<FileOpsBatchDTO[]>([])
  const [busy, setBusy] = useState(false)
  /** Text typed into "Keep newest", saved on blur / Enter (not per keystroke). */
  const [keepDraft, setKeepDraft] = useState<string | null>(null)
  const toast = useApp((s) => s.toast)

  const refresh = useCallback(() => {
    void rpc('fileops.backups', {}).then(setBackups).catch(logged('fileops.backups'))
    void rpc('fileops.restoreStatus', {}).then(setStatus).catch(logged('fileops.restoreStatus'))
    void rpc('fileops.backupLocation', {}).then(setLocation).catch(logged('fileops.backupLocation'))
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
      // The backup carries this window's theme/accent/layout: make sure the catalog copy is current.
      await pushDevicePrefs()
      const b = await rpc('fileops.backupNow', {})
      toast(t('fileops.backups.backedUp', { size: fmtBytes(b.bytes) }), 'success')
    } catch (e) {
      toastError(e, 'fileops.backupNow')
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const restartNotice = (what: string) =>
    native('dialog.confirm', {
      message: t('fileops.backups.restartMessage'),
      detail: t('fileops.backups.restartDetail', { what }),
      buttons: [t('common.ok')]
    })

  const restoreFromFile = async () => {
    const f = await native('dialog.openFile', {
      title: t('fileops.backups.chooseBackupTitle'),
      filters: [{ name: t('fileops.backups.backupFilter'), extensions: ['sqlite'] }]
    })
    if (!f) return
    const ok = await native('dialog.confirm', {
      message: t('fileops.backups.restoreFromFileMessage', { file: f.path.split('/').pop() }),
      detail: t('fileops.backups.restoreFromFileDetail'),
      buttons: [t('fileops.backups.restoreOnNextStart'), t('common.cancel')],
      destructive: true
    })
    if (ok !== 0) return
    try {
      setStatus(await rpc('fileops.restoreFromFile', { token: f.token }))
      refresh()
      await restartNotice(f.path.split('/').pop() ?? f.path)
    } catch (e) {
      toastError(e, 'fileops.restoreFromFile')
    }
  }

  const chooseFolder = async () => {
    const f = await native('dialog.openFile', { title: t('fileops.backups.chooseFolderTitle'), directory: true })
    if (!f) return
    try {
      setLocation(await rpc('fileops.setBackupLocation', { token: f.token }))
      refresh()
    } catch (e) {
      toastError(e, 'fileops.setBackupLocation')
    }
  }
  const defaultFolder = async () => {
    try {
      setLocation(await rpc('fileops.setBackupLocation', { token: null }))
      refresh()
    } catch (e) {
      toastError(e, 'fileops.setBackupLocation')
    }
  }

  const restore = async (b: BackupDTO) => {
    const ok = await native('dialog.confirm', {
      message: t('fileops.backups.restoreMessage', { date: fmtDate(b.createdAt) }),
      detail: t('fileops.backups.restoreDetail'),
      buttons: [t('fileops.backups.restoreOnNextStart'), t('common.cancel')],
      destructive: true
    })
    if (ok !== 0) return
    try {
      setStatus(await rpc('fileops.restoreBackup', { name: b.name }))
      await restartNotice(b.name)
    } catch (e) {
      toastError(e, 'fileops.restoreBackup')
    }
  }

  const remove = async (b: BackupDTO) => {
    const ok = await native('dialog.confirm', {
      message: t('fileops.backups.deleteMessage', { name: b.name }),
      detail: t('fileops.backups.deleteDetail', { size: fmtBytes(b.bytes), date: fmtDate(b.createdAt) }),
      buttons: [t('common.delete'), t('common.cancel')],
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
          <h3 className="flex-1 text-[13px] font-semibold">{t('fileops.backups.heading')}</h3>
          <Button size="sm" variant="ghost" onClick={() => void restoreFromFile()}>
            <FileInput size={12} /> {t('fileops.backups.restoreFromFile')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void backupNow()}>
            {busy ? t('fileops.backups.backingUp') : t('fileops.backups.backUpNow')}
          </Button>
        </div>
        <p className="mb-3 text-xs text-muted">{t('fileops.backups.intro')}</p>
        {location && (
          <div className="mb-3 flex items-center gap-2 rounded-md border border-line px-3 py-2 text-xs">
            <FolderOpen size={13} className="shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="text-muted">{t('fileops.backups.savedIn')}</div>
              <div className="truncate font-mono text-[11px]" title={location.path}>
                {location.path}
              </div>
              {!location.available && <div className="text-warn">{t('fileops.backups.unreachable', { path: location.custom })}</div>}
            </div>
            <Button size="sm" onClick={() => void chooseFolder()}>
              {t('fileops.backups.chooseFolder')}
            </Button>
            {location.custom && (
              <Button size="sm" variant="ghost" onClick={() => void defaultFolder()}>
                {t('fileops.backups.useDefault')}
              </Button>
            )}
          </div>
        )}
        {settings && (
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Field label={t('fileops.backups.automatic')}>
              <Select className="w-full" value={settings['backup.schedule']} onChange={(e) => void setKey('backup.schedule', e.target.value)}>
                <option value="off">{t('fileops.backups.off')}</option>
                <option value="daily">{t('fileops.backups.daily')}</option>
                <option value="weekly">{t('fileops.backups.weekly')}</option>
              </Select>
            </Field>
            <Field label={t('fileops.backups.keepNewest')}>
              <Input
                type="number"
                min={1}
                max={50}
                className="w-full"
                value={keepDraft ?? settings['backup.keep']}
                onChange={(e) => setKeepDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={() => {
                  if (keepDraft === null) return
                  const keep = Math.max(1, Math.min(50, Math.floor(Number(keepDraft) || 1)))
                  setKeepDraft(null)
                  if (keep !== settings['backup.keep']) void setKey('backup.keep', keep)
                }}
              />
            </Field>
          </div>
        )}
        {status?.pending && (
          <div className="mb-2 flex items-center gap-2 rounded-md border border-warn/50 bg-warn/10 px-3 py-2 text-xs">
            <span className="flex-1">{t('fileops.backups.pending', { file: status.pending })}</span>
            <Button
              size="sm"
              onClick={() =>
                void rpc('fileops.cancelRestore', {})
                  .then(setStatus)
                  .catch((e: unknown) => toastError(e, 'fileops.cancelRestore'))
              }
            >
              {t('fileops.backups.cancelRestore')}
            </Button>
          </div>
        )}
        {status?.last && !status.pending && (
          <div className={cx('mb-2 rounded-md border px-3 py-2 text-xs', status.last.ok ? 'border-line text-muted' : 'border-err/50 text-err')}>
            {status.last.ok
              ? status.last.savedAs
                ? t('fileops.backups.restoredSaved', { file: status.last.file, date: fmtDate(status.last.at), savedAs: status.last.savedAs })
                : t('fileops.backups.restored', { file: status.last.file, date: fmtDate(status.last.at) })
              : t('fileops.backups.restoreFailed', { file: status.last.file, error: status.last.error ?? t('fileops.backups.unknownError') })}
          </div>
        )}
        <div className="rounded-md border border-line">
          {backups.length === 0 && <div className="px-3 py-2 text-xs text-faint">{t('fileops.backups.empty')}</div>}
          {backups.map((b) => (
            <div key={b.name} className="flex items-center gap-2 border-b border-line/50 px-3 py-1 last:border-b-0">
              <span className="w-36 text-[12px]">{fmtDate(b.createdAt)}</span>
              <span className="w-24 text-[11px] text-muted">
                {t(KIND_LABEL[b.kind])}
                {b.inCustomFolder && t('fileops.backups.chosenFolder')}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={b.name}>
                {b.name}
              </span>
              <span className="w-16 text-right text-[11px] text-muted">{fmtBytes(b.bytes)}</span>
              <IconButton label={t('fileops.backups.restoreThis')} onClick={() => void restore(b)}>
                <RotateCcw size={13} />
              </IconButton>
              <IconButton label={t('fileops.backups.deleteThis')} onClick={() => void remove(b)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 className="mb-2 text-[13px] font-semibold">{t('fileops.backups.historyHeading')}</h3>
        <p className="mb-2 text-xs text-muted">{t('fileops.backups.historyIntro')}</p>
        <div className="rounded-md border border-line">
          {batches.length === 0 && <div className="px-3 py-2 text-xs text-faint">{t('fileops.backups.historyEmpty')}</div>}
          {batches.map((b) => (
            <div key={b.id} className="flex items-center gap-2 border-b border-line/50 px-3 py-1.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="text-[12px]">
                  {b.label} <span className="text-muted">· {Object.hasOwn(STATE_LABEL, b.state) ? t(STATE_LABEL[b.state]) : b.state}</span>
                </div>
                <div className="truncate font-mono text-[11px] text-faint" title={b.error ?? undefined}>
                  {fmtDate(b.createdAt)} · {b.samples.map((s) => `${s.from} → ${s.to}`).join(', ')}
                </div>
              </div>
              {b.canUndo && (
                <Button size="sm" onClick={() => void undoFileBatch(b.id)}>
                  <Undo2 size={12} /> {t('common.undo')}
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
