import { useEffect, useMemo, useRef, useState } from 'react'
import type { RootDTO } from '@shared/types'
import { t, type MessageKey } from '@shared/i18n'
import type { OrganizeOptions, OrganizePreviewDTO, OrganizeScope } from '@shared/contract/fileops'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { logged, reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet, cx } from '../../components/ui'
import { Field, Select, ToggleRow } from './form'
import { undoFileBatch } from './undo'

/**
 * Organize into Folders (LIB-09): folder template (+ optional rename), target library folder, dry-run preview,
 * native confirmation with counts, progress (job center: pause/stop), undo via the journal.
 */

const TOKENS: { token: string; label: MessageKey }[] = [
  { token: '{date:YYYY}', label: 'fileops.organize.token.year' },
  { token: '{date:YYYY-MM}', label: 'fileops.organize.token.month' },
  { token: '{date:YYYY-MM-DD}', label: 'fileops.organize.token.day' },
  { token: '{camera}', label: 'fileops.organize.token.camera' },
  { token: '{city}', label: 'fileops.organize.token.city' },
  { token: '/', label: 'fileops.organize.token.slash' }
]

const STATUS: Record<OrganizePreviewDTO['items'][number]['status'], { label: MessageKey | null; cls: string }> = {
  move: { label: null, cls: '' },
  unchanged: { label: 'fileops.organize.status.unchanged', cls: 'text-faint' },
  resolved: { label: 'fileops.organize.status.resolved', cls: 'text-warn' },
  skipped: { label: 'fileops.organize.status.skipped', cls: 'text-warn' },
  blocked: { label: 'fileops.organize.status.blocked', cls: 'text-err' }
}

const EMPTY: OrganizePreviewDTO = {
  total: 0,
  move: 0,
  unchanged: 0,
  resolved: 0,
  skipped: 0,
  blocked: 0,
  companions: 0,
  files: 0,
  newFolders: 0,
  rootName: '',
  sourceRoots: [],
  items: []
}

/** `scopeLabel`: what a folder scope covers; null for a selection (counted by the preview). */
export function OrganizeSheet({
  scope,
  scopeLabel,
  rootId,
  onClose
}: {
  scope: OrganizeScope
  scopeLabel: string | null
  rootId: number | null
  onClose: () => void
}) {
  const [roots, setRoots] = useState<RootDTO[]>([])
  const [opts, setOpts] = useState<OrganizeOptions>({ rootId: rootId ?? 0, template: '', rename: null, onConflict: 'suffix', removeEmpty: true })
  const [renameOn, setRenameOn] = useState(false)
  const [renameTemplate, setRenameTemplate] = useState('')
  /** The user picked the target: the preview no longer suggests the photos' own library folder. */
  const [picked, setPicked] = useState(rootId !== null)
  const [preview, setPreview] = useState<OrganizePreviewDTO | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  /** A move started from this sheet is running (progress events of other moves, e.g. an undo, are ignored). */
  const active = useRef(false)
  const set = <K extends keyof OrganizeOptions>(k: K, v: OrganizeOptions[K]) => setOpts((o) => ({ ...o, [k]: v }))
  const rename = renameOn && renameTemplate.trim() ? renameTemplate : null
  const options = useMemo<OrganizeOptions>(() => ({ ...opts, rename }), [opts, rename])

  useEffect(() => {
    void rpc('settings.getAll', {})
      .then((s) => {
        setOpts((o) => ({ ...o, template: o.template || s['fileops.organizeTemplate'], removeEmpty: s['fileops.organizeRemoveEmpty'] }))
        setRenameTemplate((v) => v || s['fileops.renameTemplate'])
      })
      .catch(logged('fileops.organizeSettings'))
    void rpc('library.listRoots', {})
      .then((rs) => {
        setRoots(rs)
        setOpts((o) => (o.rootId || !rs.length ? o : { ...o, rootId: (rs.find((r) => r.status === 'online') ?? rs[0]).id }))
      })
      .catch(logged('fileops.organizeRoots'))
    return onEvent('fileops.progress', (p) => p.op === 'organize' && active.current && setProgress({ done: p.done, total: p.total }))
  }, [])

  useEffect(() => {
    if (!options.template.trim() || !options.rootId) return
    let alive = true
    const timer = setTimeout(() => {
      void rpc('fileops.organizePreview', { scope, options, limit: 60 })
        .then((p) => {
          if (!alive) return
          setPreview(p)
          // All photos live in one library folder: organize inside it unless the user chose another.
          const own = p.sourceRoots.length === 1 ? p.sourceRoots[0] : null
          if (!picked && own !== null && own !== options.rootId) setOpts((o) => ({ ...o, rootId: own }))
        })
        .catch((e: unknown) => {
          // Shown in the sheet as the preview error.
          reportError('fileops.organizePreview', e)
          if (alive) setPreview({ ...EMPTY, error: errMessage(e) })
        })
    }, 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [scope, options, picked])

  const moves = preview ? preview.move + preview.resolved : 0
  const running = progress !== null

  const apply = async () => {
    if (!preview || !moves) return
    const samples = preview.items
      .filter((i) => i.status === 'move' || i.status === 'resolved')
      .slice(0, 6)
      .map((i) => `• ${i.from} → ${i.to}`)
    const notes = [
      preview.companions && t('fileops.organize.noteCompanions', { count: preview.companions }),
      preview.resolved && t('fileops.organize.noteResolved', { count: preview.resolved }),
      preview.skipped && t('fileops.organize.noteSkipped', { count: preview.skipped }),
      preview.blocked && t('fileops.organize.noteBlocked', { count: preview.blocked }),
      preview.unchanged && t('fileops.organize.noteUnchanged', { count: preview.unchanged })
    ].filter(Boolean)
    const detail = [
      t('fileops.organize.confirmCounts', { files: preview.files, folders: preview.newFolders }),
      `${samples.join('\n')}${moves > samples.length ? `\n${t('fileops.organize.andMore', { count: moves - samples.length })}` : ''}`,
      ...(notes.length ? [notes.join('\n')] : []),
      t('fileops.organize.confirmFooter')
    ].join('\n\n')
    const choice = await native('dialog.confirm', {
      message: t('fileops.organize.confirmMessage', { count: moves, root: preview.rootName }),
      detail: detail.slice(0, 3990),
      buttons: [t('fileops.organize.move'), t('common.cancel')]
    })
    if (choice !== 0) return
    active.current = true
    setProgress({ done: 0, total: preview.files })
    const toast = useApp.getState().toast
    try {
      const r = await rpc('fileops.organize', { scope, options })
      void rpc('settings.set', { key: 'fileops.organizeTemplate', value: opts.template }).catch(logged('fileops.organizeTemplate'))
      void rpc('settings.set', { key: 'fileops.organizeRemoveEmpty', value: opts.removeEmpty }).catch(logged('fileops.organizeRemoveEmpty'))
      const batchId = r.batchId
      toast(
        t('fileops.organize.doneToast', { label: r.label, done: r.done, failed: r.failed, cancelled: r.cancelled ? 'yes' : 'no' }),
        r.failed ? 'error' : 'success',
        batchId !== null && r.done ? { label: t('common.undo'), run: () => void undoFileBatch(batchId) } : undefined
      )
      onClose()
    } catch (e) {
      toastError(e, 'fileops.organize')
    } finally {
      active.current = false
      setProgress(null)
    }
  }

  return (
    <Sheet
      title={t('fileops.organize.title')}
      onClose={() => !running && onClose()}
      width={760}
      footer={
        running ? (
          <Button onClick={() => void rpc('jobs.cancel', { kind: 'organize' }).catch(logged('fileops.organizeCancel'))}>{t('fileops.organize.stop')}</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!moves || !!preview?.error} onClick={() => void apply()}>
              {moves ? t('fileops.organize.moveCount', { count: moves }) : t('fileops.organize.move')}
            </Button>
          </>
        )
      }
    >
      <p className="mb-3 text-xs text-muted">
        {scopeLabel ?? (preview && !preview.error ? t('fileops.organize.scopeSelection', { count: preview.total - preview.companions }) : '\u00a0')}
      </p>
      <div className="grid grid-cols-[2fr_3fr] gap-3">
        <Field label={t('fileops.organize.target')}>
          <Select
            className="w-full"
            value={opts.rootId || ''}
            disabled={running}
            onChange={(e) => {
              setPicked(true)
              set('rootId', Number(e.target.value))
            }}
          >
            {roots.map((r) => (
              <option key={r.id} value={r.id} disabled={r.status !== 'online'}>
                {r.status === 'online' ? r.name : t('fileops.organize.offline', { name: r.name })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('fileops.organize.template')} hint={t('fileops.organize.templateHint')}>
          <Input
            className="w-full font-mono"
            value={opts.template}
            onChange={(e) => set('template', e.target.value)}
            spellCheck={false}
            disabled={running}
            autoFocus
          />
        </Field>
      </div>
      <div className="-mt-1 mb-3 flex flex-wrap gap-1">
        {TOKENS.map((tok) => (
          <button
            key={tok.token}
            className="rounded bg-elev px-1.5 py-0.5 text-[11px] text-muted hover:text-fg"
            title={tok.token}
            disabled={running}
            onClick={() => set('template', opts.template + tok.token)}
          >
            {t(tok.label)}
          </button>
        ))}
      </div>
      <ToggleRow label={t('fileops.organize.rename')} hint={t('fileops.organize.renameHint')} checked={renameOn} onChange={setRenameOn} disabled={running} />
      {renameOn && (
        <Field label={t('fileops.organize.renameTemplate')}>
          <Input
            className="w-full font-mono"
            value={renameTemplate}
            onChange={(e) => setRenameTemplate(e.target.value)}
            spellCheck={false}
            disabled={running}
          />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('fileops.organize.conflict')}>
          <Select
            className="w-full"
            value={opts.onConflict}
            disabled={running}
            onChange={(e) => set('onConflict', e.target.value === 'skip' ? 'skip' : 'suffix')}
          >
            <option value="suffix">{t('fileops.organize.addNumber')}</option>
            <option value="skip">{t('fileops.organize.skipFile')}</option>
          </Select>
        </Field>
        <ToggleRow
          label={t('fileops.organize.removeEmpty')}
          hint={t('fileops.organize.removeEmptyHint')}
          checked={opts.removeEmpty}
          onChange={(v) => set('removeEmpty', v)}
          disabled={running}
        />
      </div>

      <div className="mt-3 rounded-md border border-line">
        <div className="flex items-center gap-3 border-b border-line px-3 py-1.5 text-xs text-muted">
          <span className="font-medium text-fg">{t('fileops.organize.preview')}</span>
          {preview && !preview.error && (
            <span>
              {t('fileops.organize.summary', {
                total: preview.total,
                moves,
                resolved: preview.resolved,
                skipped: preview.skipped,
                blocked: preview.blocked,
                unchanged: preview.unchanged
              })}
            </span>
          )}
        </div>
        <div className="max-h-72 overflow-auto font-mono text-[12px]">
          {preview?.error && <div className="px-3 py-2 text-err">{preview.error}</div>}
          {preview?.items.map((i) => {
            const st = STATUS[i.status]
            return (
              <div key={i.photoId} className="flex items-center gap-2 border-b border-line/40 px-3 py-0.5" title={i.reason}>
                <span className="w-[40%] truncate text-muted" title={i.from}>
                  {i.from}
                </span>
                <span className="text-faint">→</span>
                <span className={cx('min-w-0 flex-1 truncate', i.status === 'unchanged' && 'text-faint')} title={i.to}>
                  {i.to}
                </span>
                {i.companion && (
                  <span className="text-[10px] text-faint" title={t('fileops.organize.pairTitle')}>
                    {t('fileops.organize.pair')}
                  </span>
                )}
                {i.sidecars > 0 && (
                  <span className="text-[10px] text-faint" title={t('fileops.organize.sidecarsTitle')}>
                    {t('fileops.organize.sidecars', { count: i.sidecars })}
                  </span>
                )}
                {st.label && <span className={cx('text-[10px]', st.cls)}>{t(st.label)}</span>}
              </div>
            )
          })}
          {preview && !preview.error && preview.total > preview.items.length && (
            <div className="px-3 py-1 text-faint">{t('fileops.organize.more', { count: preview.total - preview.items.length })}</div>
          )}
        </div>
      </div>
      {running && (
        <div className="mt-3">
          <div className="mb-1 text-xs text-muted">{t('fileops.organize.moving', { done: progress.done, total: progress.total })}</div>
          <Progress value={progress.total ? progress.done / progress.total : 0} />
        </div>
      )}
    </Sheet>
  )
}
