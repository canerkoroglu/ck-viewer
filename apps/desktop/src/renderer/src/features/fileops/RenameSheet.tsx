import { useEffect, useState } from 'react'
import type { SelectionDTO } from '@shared/types'
import { t, type MessageKey } from '@shared/i18n'
import type { RenameOptions, RenamePreviewDTO } from '@shared/contract/fileops'
import { errMessage, native, rpc } from '../../lib/rpc'
import { logged, reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow } from './form'

/** Batch rename sheet (LIB-08): template, live preview, native confirmation, undo via journal. */

const TOKENS: { token: string; label: MessageKey }[] = [
  { token: '{name}', label: 'fileops.rename.token.name' },
  { token: '{date:YYYY-MM-DD}', label: 'fileops.rename.token.date' },
  { token: '{time:HHmmss}', label: 'fileops.rename.token.time' },
  { token: '{camera}', label: 'fileops.rename.token.camera' },
  { token: '{seq:4}', label: 'fileops.rename.token.seq' },
  { token: '{rating}', label: 'fileops.rename.token.rating' },
  { token: '{city}', label: 'fileops.rename.token.city' },
  { token: '{ext}', label: 'fileops.rename.token.ext' }
]

const STATUS: Record<string, { label: MessageKey | null; cls: string }> = {
  rename: { label: null, cls: '' },
  unchanged: { label: 'fileops.rename.status.unchanged', cls: 'text-faint' },
  resolved: { label: 'fileops.rename.status.resolved', cls: 'text-warn' },
  skipped: { label: 'fileops.rename.status.skipped', cls: 'text-warn' },
  blocked: { label: 'fileops.rename.status.blocked', cls: 'text-err' }
}

export async function undoRenameBatch(batchId: number): Promise<void> {
  const toast = useApp.getState().toast
  try {
    const r = await rpc('fileops.undoBatch', { batchId })
    toast(t('fileops.rename.undoToast', { label: r.label, done: r.done, failed: r.failed }), r.failed ? 'error' : 'success')
  } catch (e) {
    toastError(e, 'fileops.undoBatch')
  }
}

export function RenameSheet({ sel, onClose }: { sel: SelectionDTO; onClose: () => void }) {
  const [opts, setOpts] = useState<RenameOptions>({ template: '', start: 1, sort: 'taken', onConflict: 'suffix', keepPairs: true })
  const [preview, setPreview] = useState<RenamePreviewDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof RenameOptions>(k: K, v: RenameOptions[K]) => setOpts((o) => ({ ...o, [k]: v }))

  useEffect(() => {
    void rpc('settings.getAll', {})
      .then((s) => setOpts((o) => (o.template ? o : { ...o, template: s['fileops.renameTemplate'] })))
      .catch(logged('fileops.renameTemplate'))
  }, [])
  useEffect(() => {
    if (!opts.template.trim()) return
    let alive = true
    const timer = setTimeout(() => {
      void rpc('fileops.renamePreview', { sel, options: opts, limit: 40 })
        .then((p) => alive && setPreview(p))
        .catch((e: unknown) => {
          // Shown in the sheet as the preview error.
          reportError('fileops.renamePreview', e)
          if (alive) setPreview({ total: 0, rename: 0, unchanged: 0, resolved: 0, skipped: 0, blocked: 0, items: [], error: errMessage(e) })
        })
    }, 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [sel, opts])

  const changes = preview ? preview.rename + preview.resolved : 0

  const apply = async () => {
    if (!preview || !changes) return
    const samples = preview.items
      .filter((i) => i.status === 'rename' || i.status === 'resolved')
      .slice(0, 6)
      .map((i) => `• ${i.from} → ${i.to}`)
    const notes = [
      preview.resolved && t('fileops.rename.noteResolved', { count: preview.resolved }),
      preview.skipped && t('fileops.rename.noteSkipped', { count: preview.skipped }),
      preview.blocked && t('fileops.rename.noteBlocked', { count: preview.blocked }),
      preview.unchanged && t('fileops.rename.noteUnchanged', { count: preview.unchanged })
    ].filter(Boolean)
    const choice = await native('dialog.confirm', {
      message: t('fileops.rename.confirmMessage', { count: changes }),
      detail:
        `${samples.join('\n')}${changes > samples.length ? `\n${t('fileops.rename.andMore', { count: changes - samples.length })}` : ''}\n\n${notes.length ? `${notes.join('\n')}\n\n` : ''}${t('fileops.rename.confirmFooter')}`.slice(
          0,
          3990
        ),
      buttons: [t('common.rename'), t('common.cancel')]
    })
    if (choice !== 0) return
    setBusy(true)
    const toast = useApp.getState().toast
    try {
      const r = await rpc('fileops.rename', { sel, options: opts })
      void rpc('settings.set', { key: 'fileops.renameTemplate', value: opts.template }).catch(logged('fileops.renameTemplate'))
      const batchId = r.batchId
      toast(
        t('fileops.rename.doneToast', { label: r.label, done: r.done, failed: r.failed }),
        r.failed ? 'error' : 'success',
        batchId !== null && r.done ? { label: t('common.undo'), run: () => void undoRenameBatch(batchId) } : undefined
      )
      onClose()
    } catch (e) {
      toastError(e, 'fileops.rename')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      title={t('fileops.rename.title')}
      onClose={onClose}
      width={720}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !changes || !!preview?.error} onClick={() => void apply()}>
            {busy ? t('fileops.rename.renaming') : changes ? t('fileops.rename.renameCount', { count: changes }) : t('common.rename')}
          </Button>
        </>
      }
    >
      <Field label={t('fileops.rename.template')} hint={t('fileops.rename.templateHint')}>
        <Input className="w-full font-mono" value={opts.template} onChange={(e) => set('template', e.target.value)} spellCheck={false} autoFocus />
      </Field>
      <div className="-mt-1 mb-3 flex flex-wrap gap-1">
        {TOKENS.map((tok) => (
          <button
            key={tok.token}
            className="rounded bg-elev px-1.5 py-0.5 text-[11px] text-muted hover:text-fg"
            title={tok.token}
            onClick={() => set('template', opts.template + tok.token)}
          >
            {t(tok.label)}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t('fileops.rename.order')}>
          <Select
            className="w-full"
            value={opts.sort}
            onChange={(e) => set('sort', e.target.value === 'name' ? 'name' : e.target.value === 'selection' ? 'selection' : 'taken')}
          >
            <option value="taken">{t('fileops.rename.captureTime')}</option>
            <option value="name">{t('fileops.rename.fileName')}</option>
            <option value="selection">{t('fileops.rename.selectionOrder')}</option>
          </Select>
        </Field>
        <Field label={t('fileops.rename.start')}>
          <Input
            type="number"
            min={0}
            className="w-full"
            value={opts.start}
            onChange={(e) => set('start', Math.max(0, Math.floor(Number(e.target.value) || 0)))}
          />
        </Field>
        <Field label={t('fileops.rename.conflict')}>
          <Select className="w-full" value={opts.onConflict} onChange={(e) => set('onConflict', e.target.value === 'skip' ? 'skip' : 'suffix')}>
            <option value="suffix">{t('fileops.rename.addNumber')}</option>
            <option value="skip">{t('fileops.rename.skipFile')}</option>
          </Select>
        </Field>
      </div>
      <ToggleRow
        label={t('fileops.rename.keepPairs')}
        hint={t('fileops.rename.keepPairsHint')}
        checked={opts.keepPairs}
        onChange={(v) => set('keepPairs', v)}
      />

      <div className="mt-3 rounded-md border border-line">
        <div className="flex items-center gap-3 border-b border-line px-3 py-1.5 text-xs text-muted">
          <span className="font-medium text-fg">{t('fileops.rename.preview')}</span>
          {preview && !preview.error && (
            <span>
              {t('fileops.rename.summary', {
                total: preview.total,
                changes,
                resolved: preview.resolved,
                skipped: preview.skipped,
                blocked: preview.blocked
              })}
            </span>
          )}
        </div>
        <div className="max-h-72 overflow-auto font-mono text-[12px]">
          {preview?.error && <div className="px-3 py-2 text-err">{preview.error}</div>}
          {preview?.items.map((i) => (
            <div key={`${i.photoId}-${i.from}`} className="flex items-center gap-2 border-b border-line/40 px-3 py-0.5" title={i.reason}>
              <span className="w-[42%] truncate text-muted">{i.from}</span>
              <span className="text-faint">→</span>
              <span className={cx('min-w-0 flex-1 truncate', i.status === 'unchanged' && 'text-faint')}>{i.to}</span>
              {i.sidecars > 0 && <span className="text-[10px] text-faint">{t('fileops.rename.xmp')}</span>}
              {STATUS[i.status].label && <span className={cx('text-[10px]', STATUS[i.status].cls)}>{t(STATUS[i.status].label as MessageKey)}</span>}
            </div>
          ))}
          {preview && !preview.error && preview.total > preview.items.length && (
            <div className="px-3 py-1 text-faint">{t('fileops.rename.more', { count: preview.total - preview.items.length })}</div>
          )}
        </div>
      </div>
    </Sheet>
  )
}
