import { useEffect, useState } from 'react'
import type { SelectionDTO } from '@shared/types'
import type { RenameOptions, RenamePreviewDTO } from '@shared/contract/fileops'
import { errMessage, native, rpc } from '../../lib/rpc'
import { logged, reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow } from './form'

/** Batch rename sheet (LIB-08): template, live preview, native confirmation, undo via journal. */

const TOKENS: { token: string; label: string }[] = [
  { token: '{name}', label: 'Original name' },
  { token: '{date:YYYY-MM-DD}', label: 'Date' },
  { token: '{time:HHmmss}', label: 'Time' },
  { token: '{camera}', label: 'Camera' },
  { token: '{seq:4}', label: 'Sequence' },
  { token: '{rating}', label: 'Rating' },
  { token: '{city}', label: 'City' },
  { token: '{ext}', label: 'Extension' }
]

const STATUS: Record<string, { label: string; cls: string }> = {
  rename: { label: '', cls: '' },
  unchanged: { label: 'unchanged', cls: 'text-faint' },
  resolved: { label: 'renumbered', cls: 'text-warn' },
  skipped: { label: 'skipped', cls: 'text-warn' },
  blocked: { label: 'blocked', cls: 'text-err' }
}

export async function undoRenameBatch(batchId: number): Promise<void> {
  const toast = useApp.getState().toast
  try {
    const r = await rpc('fileops.undoBatch', { batchId })
    toast(`${r.label}: ${r.done} restored${r.failed ? `, ${r.failed} failed` : ''}`, r.failed ? 'error' : 'success')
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
    const t = setTimeout(() => {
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
      clearTimeout(t)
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
      preview.resolved && `${preview.resolved} name conflict(s) get a numeric suffix`,
      preview.skipped && `${preview.skipped} skipped (name in use)`,
      preview.blocked && `${preview.blocked} can't be renamed (offline, read-only or missing)`,
      preview.unchanged && `${preview.unchanged} already named this way`
    ].filter(Boolean)
    const choice = await native('dialog.confirm', {
      message: `Rename ${changes} ${changes === 1 ? 'file' : 'files'} on disk?`,
      detail:
        `${samples.join('\n')}${changes > samples.length ? `\n… and ${changes - samples.length} more` : ''}\n\n${notes.length ? `${notes.join('\n')}\n\n` : ''}XMP sidecars are renamed with their photos. You can undo this from Edit › Undo or Settings › Backups & File Operations.`.slice(
          0,
          3990
        ),
      buttons: ['Rename', 'Cancel']
    })
    if (choice !== 0) return
    setBusy(true)
    const toast = useApp.getState().toast
    try {
      const r = await rpc('fileops.rename', { sel, options: opts })
      void rpc('settings.set', { key: 'fileops.renameTemplate', value: opts.template }).catch(logged('fileops.renameTemplate'))
      const batchId = r.batchId
      toast(
        `${r.label}: ${r.done} renamed${r.failed ? `, ${r.failed} failed` : ''}`,
        r.failed ? 'error' : 'success',
        batchId !== null && r.done ? { label: 'Undo', run: () => void undoRenameBatch(batchId) } : undefined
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
      title="Rename Files"
      onClose={onClose}
      width={720}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !changes || !!preview?.error} onClick={() => void apply()}>
            {busy ? 'Renaming…' : changes ? `Rename ${changes}` : 'Rename'}
          </Button>
        </>
      }
    >
      <Field label="Name template" hint="The original extension is always kept. Date/time use the capture time.">
        <Input className="w-full font-mono" value={opts.template} onChange={(e) => set('template', e.target.value)} spellCheck={false} autoFocus />
      </Field>
      <div className="-mt-1 mb-3 flex flex-wrap gap-1">
        {TOKENS.map((t) => (
          <button
            key={t.token}
            className="rounded bg-elev px-1.5 py-0.5 text-[11px] text-muted hover:text-fg"
            title={t.token}
            onClick={() => set('template', opts.template + t.token)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Order">
          <Select
            className="w-full"
            value={opts.sort}
            onChange={(e) => set('sort', e.target.value === 'name' ? 'name' : e.target.value === 'selection' ? 'selection' : 'taken')}
          >
            <option value="taken">Capture time</option>
            <option value="name">File name</option>
            <option value="selection">Selection order</option>
          </Select>
        </Field>
        <Field label="Sequence starts at">
          <Input
            type="number"
            min={0}
            className="w-full"
            value={opts.start}
            onChange={(e) => set('start', Math.max(0, Math.floor(Number(e.target.value) || 0)))}
          />
        </Field>
        <Field label="When a name is taken">
          <Select className="w-full" value={opts.onConflict} onChange={(e) => set('onConflict', e.target.value === 'skip' ? 'skip' : 'suffix')}>
            <option value="suffix">Add a number (-2, -3…)</option>
            <option value="skip">Skip the file</option>
          </Select>
        </Field>
      </div>
      <ToggleRow
        label="Keep RAW+JPEG pairs together"
        hint="Files sharing a name in a folder get the same sequence number."
        checked={opts.keepPairs}
        onChange={(v) => set('keepPairs', v)}
      />

      <div className="mt-3 rounded-md border border-line">
        <div className="flex items-center gap-3 border-b border-line px-3 py-1.5 text-xs text-muted">
          <span className="font-medium text-fg">Preview</span>
          {preview && !preview.error && (
            <span>
              {preview.total} selected · {changes} to rename
              {preview.resolved ? ` · ${preview.resolved} renumbered` : ''}
              {preview.skipped ? ` · ${preview.skipped} skipped` : ''}
              {preview.blocked ? ` · ${preview.blocked} blocked` : ''}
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
              {i.sidecars > 0 && <span className="text-[10px] text-faint">+xmp</span>}
              {STATUS[i.status].label && <span className={cx('text-[10px]', STATUS[i.status].cls)}>{STATUS[i.status].label}</span>}
            </div>
          ))}
          {preview && !preview.error && preview.total > preview.items.length && (
            <div className="px-3 py-1 text-faint">… {preview.total - preview.items.length} more</div>
          )}
        </div>
      </div>
    </Sheet>
  )
}
