import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Copy, Database, FolderInput, FolderPlus, Images, Loader2, Lock, RefreshCw, Undo2 } from 'lucide-react'
import type { ImportKind, ImportOptions, ImportPreviewDTO, ImportRunDTO, PhotosLibraryDTO } from '@shared/contract/importers'
import { getLocale, t, type MessageKey } from '@shared/i18n'
import { isMac, native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, HEADING, Progress, Sheet, Toggle, cx } from '../../components/ui'
import { KIND_LABEL, applyImport, refreshLibrary, startImport, useImport } from './store'

const n = (v: number) => v.toLocaleString(getLocale())

async function copyLines(lines: string[]): Promise<void> {
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    useApp.getState().toast(t('importers.copiedPaths', { count: lines.length }))
  } catch (e) {
    toastError(e, 'importers.copy')
  }
}

function Stat({ label, value, detail }: { label: string; value: number; detail?: string }) {
  return (
    <div className="rounded-md border border-line bg-panel-2 px-3 py-2">
      <div className="text-[18px] font-semibold tabular">{n(value)}</div>
      <div className="text-[11px] text-muted">{label}</div>
      {detail && <div className="text-[11px] text-faint">{detail}</div>}
    </div>
  )
}

function OptionRow({ k, label, hint, disabled }: { k: keyof ImportOptions; label: string; hint?: string; disabled?: boolean }) {
  const value = useImport((s) => s.options[k])
  const setOption = useImport((s) => s.setOption)
  return (
    <label className="flex items-start gap-3 py-1.5">
      <Toggle checked={value && !disabled} disabled={disabled} onChange={(v) => setOption(k, v)} label={label} />
      <div className="min-w-0">
        <div className={disabled ? 'text-faint' : ''}>{label}</div>
        {hint && <div className="text-[11px] text-muted">{hint}</div>}
      </div>
    </label>
  )
}

function UnmatchedList({ paths, total, truncated }: { paths: string[]; total: number; truncated: boolean }) {
  if (!total) return null
  return (
    <div className="mt-3">
      <div className="mb-1 flex items-center">
        <div className="flex-1 text-[12px] text-muted">{t('importers.unmatched', { total, truncated, listed: paths.length })}</div>
        <Button size="sm" variant="ghost" onClick={() => void copyLines(paths)}>
          <Copy size={12} /> {t('importers.copy')}
        </Button>
      </div>
      <pre className="max-h-32 overflow-auto rounded-md border border-line bg-bg p-2 text-[11px] leading-4 text-muted select-text">
        {paths.slice(0, 500).join('\n')}
      </pre>
    </div>
  )
}

/** Apple Photos: where the library's originals are catalogued, with "Add Originals Folder" / "Refresh". */
function PhotosLibraryBanner({ lib }: { lib: PhotosLibraryDTO }) {
  if (lib.rootId === null)
    return (
      <div className="flex items-start gap-3 rounded-md border border-line bg-panel-2 px-3 py-2 text-[12px]">
        <Lock size={14} className="mt-0.5 shrink-0 text-muted" />
        <div className="min-w-0 flex-1 space-y-2">
          <div>{t('importers.library.notAdded')}</div>
          <div className="truncate text-faint" title={lib.originalsPath}>
            {lib.originalsPath}
          </div>
          <Button size="sm" variant="primary" onClick={() => void refreshLibrary(true)}>
            <FolderPlus size={12} /> {t('importers.library.add')}
          </Button>
        </div>
      </div>
    )
  const name = lib.rootName ?? ''
  return (
    <div className="flex items-center gap-2 text-[12px] text-muted">
      {lib.scanning ? <Loader2 size={13} className="shrink-0 animate-spin" /> : <Lock size={13} className="shrink-0" />}
      <div className="min-w-0 flex-1">
        {lib.scanning
          ? t('importers.library.scanning', { name })
          : lib.enclosingRoot
            ? t('importers.library.enclosing', { name })
            : t('importers.library.catalogued', { name })}
      </div>
      <Button size="sm" variant="ghost" onClick={() => void refreshLibrary(false)}>
        <RefreshCw size={12} /> {t('importers.library.refresh')}
      </Button>
    </div>
  )
}

function NotDownloadedList({ names, total }: { names: string[]; total: number }) {
  if (!total) return null
  return (
    <div className="mt-3">
      <div className="mb-1 flex items-center">
        <div className="flex-1 text-[12px] text-muted">
          {t('importers.notDownloaded', { count: total, truncated: names.length < total, listed: names.length })}
        </div>
        <Button size="sm" variant="ghost" onClick={() => void copyLines(names)}>
          <Copy size={12} /> {t('importers.copy')}
        </Button>
      </div>
      <pre className="max-h-32 overflow-auto rounded-md border border-line bg-bg p-2 text-[11px] leading-4 text-muted select-text">
        {names.slice(0, 500).join('\n')}
      </pre>
    </div>
  )
}

function textStat(p: ImportPreviewDTO) {
  return (
    <Stat
      label={t('importers.stat.titlesCaptions')}
      value={p.text.fill}
      detail={p.text.conflict ? t('importers.stat.differ', { count: p.text.conflict }) : t('importers.stat.toFill')}
    />
  )
}

/** Apple Photos has no ratings/labels/flags: favorites, hidden, albums and locations instead. */
function ApplePhotosStats({ p }: { p: ImportPreviewDTO }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat
        label={t('importers.stat.photosMatched')}
        value={p.matched}
        detail={
          p.matchedByName
            ? t('importers.stat.matchedOfByName', { images: p.images, byName: p.matchedByName })
            : t('importers.stat.matchedOf', { images: p.images })
        }
      />
      <Stat label={t('importers.stat.keywords')} value={p.keywords} detail={t('importers.stat.assignments', { count: p.keywordAssignments })} />
      <Stat label={t('importers.stat.namedFaces')} value={p.faces} detail={t('importers.stat.people', { count: p.people })} />
      <Stat label={t('importers.stat.favoritesHidden')} value={p.favorites ?? 0} detail={t('importers.stat.hiddenCount', { count: p.hidden ?? 0 })} />
      <Stat label={t('importers.stat.albums')} value={p.collections} detail={t('importers.stat.photos', { count: p.collectionItems })} />
      {textStat(p)}
      <Stat label={t('importers.stat.locations')} value={p.locations ?? 0} detail={t('importers.stat.toAdd')} />
    </div>
  )
}

function PreviewBody({ p }: { p: ImportPreviewDTO }) {
  const isLr = p.kind === 'lightroom'
  const isApple = p.kind === 'applephotos'
  const conflicts = p.ratings.conflict + p.labels.conflict + p.flags.conflict + p.text.conflict
  const unmapped = Object.entries(p.unmappedLabels)
  return (
    <div className="space-y-3">
      <div className="truncate text-[12px] text-muted" title={p.sourcePath}>
        {p.sourcePath}
      </div>
      {p.photosLibrary && <PhotosLibraryBanner lib={p.photosLibrary} />}
      {isApple ? (
        <ApplePhotosStats p={p} />
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <Stat
            label={t('importers.stat.photosMatched')}
            value={p.matched}
            detail={
              p.matchedByName
                ? t('importers.stat.matchedOfByName', { images: p.images, byName: p.matchedByName })
                : t('importers.stat.matchedOf', { images: p.images })
            }
          />
          <Stat label={t('importers.stat.keywords')} value={p.keywords} detail={t('importers.stat.assignments', { count: p.keywordAssignments })} />
          <Stat label={t('importers.stat.namedFaces')} value={p.faces} detail={t('importers.stat.people', { count: p.people })} />
          <Stat
            label={t('importers.stat.ratings')}
            value={p.ratings.fill}
            detail={p.ratings.conflict ? t('importers.stat.differ', { count: p.ratings.conflict }) : t('importers.stat.toFill')}
          />
          <Stat
            label={t('importers.stat.labelsFlags')}
            value={p.labels.fill + p.flags.fill}
            detail={
              p.labels.conflict + p.flags.conflict ? t('importers.stat.differ', { count: p.labels.conflict + p.flags.conflict }) : t('importers.stat.toFill')
            }
          />
          {isLr ? (
            <Stat label={t('importers.stat.collections')} value={p.collections} detail={t('importers.stat.photos', { count: p.collectionItems })} />
          ) : (
            textStat(p)
          )}
        </div>
      )}
      <div className="rounded-md border border-line px-3 py-1">
        <OptionRow k="metadata" label={isApple ? t('importers.option.metadataApplePhotos') : t('importers.option.metadata')} />
        <OptionRow
          k="overwrite"
          label={t('importers.option.overwrite')}
          hint={conflicts ? t('importers.option.overwriteConflicts', { count: conflicts }) : t('importers.option.overwriteHint')}
        />
        <OptionRow k="keywords" label={t('importers.option.keywords')} />
        <OptionRow
          k="collections"
          label={t('importers.option.collections', { source: p.kind })}
          disabled={p.kind === 'digikam'}
          hint={p.kind === 'digikam' ? t('importers.option.collectionsDigikam') : undefined}
        />
        <OptionRow k="faces" label={t('importers.option.faces')} />
        {isApple && <OptionRow k="location" label={t('importers.option.location')} />}
      </div>
      {unmapped.length > 0 && (
        <div className="flex items-start gap-2 text-[12px] text-warn">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          {t('importers.unmappedLabels', { list: unmapped.map(([k, v]) => t('importers.unmappedLabel', { label: k, count: v })).join(', ') })}
        </div>
      )}
      {p.notes.map((note) => (
        <div key={note} className="text-[12px] text-muted">
          {note}
        </div>
      ))}
      <UnmatchedList paths={p.unmatchedPaths} total={p.unmatched} truncated={p.unmatchedTruncated} />
      <NotDownloadedList names={p.notDownloadedNames ?? []} total={p.notDownloaded ?? 0} />
    </div>
  )
}

function DoneBody({ run }: { run: ImportRunDTO }) {
  const r = run.result
  const p = run.preview
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${run.status === 'done' ? 'text-ok' : 'text-err'}`}>
        {run.status === 'done' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
        {run.status === 'done' ? t('importers.finished') : t('importers.stopped', { error: run.error ?? t('importers.unknownError') })}
      </div>
      {r && (
        <div className="grid grid-cols-3 gap-2">
          <Stat label={t('importers.stat.photosUpdated')} value={r.photosUpdated} />
          <Stat
            label={t('importers.stat.ratingsLabelsFlags')}
            value={r.ratings + r.labels + r.flags}
            detail={t('importers.stat.titlesCaptionsCount', { count: r.text })}
          />
          <Stat label={t('importers.stat.keywordsAssigned')} value={r.tagsAssigned} detail={t('importers.stat.newTags', { count: r.tagsCreated })} />
          <Stat label={t('importers.stat.albumsCreated')} value={r.albumsCreated} detail={t('importers.stat.photosAdded', { count: r.albumItems })} />
          <Stat label={t('importers.stat.faces')} value={r.faces} detail={t('importers.stat.newPeople', { count: r.peopleCreated })} />
          {run.kind === 'applephotos' && (
            <Stat
              label={t('importers.stat.locationsAdded')}
              value={r.locations ?? 0}
              detail={t('importers.stat.favoritesHiddenCount', { favorites: r.favorites ?? 0, hidden: r.hidden ?? 0 })}
            />
          )}
        </div>
      )}
      {p && <UnmatchedList paths={p.unmatchedPaths} total={p.unmatched} truncated={p.unmatchedTruncated} />}
    </div>
  )
}

/** Modal import flow: reading → preview + options → applying → summary. */
export function ImportSheet() {
  const s = useImport()
  if (s.stage === 'idle') return null
  const busy = s.stage === 'reading' || s.stage === 'applying'
  const pct = s.progress.total ? s.progress.done / s.progress.total : 0
  const footer =
    s.stage === 'preview' ? (
      <>
        <Button onClick={s.close}>{t('importers.cancel')}</Button>
        <Button variant="primary" disabled={!s.preview?.matched} onClick={() => void applyImport()}>
          {t('importers.importPhotos', { count: s.preview ? n(s.preview.matched) : '' })}
        </Button>
      </>
    ) : busy ? null : (
      <Button variant="primary" onClick={s.close}>
        {t('importers.close')}
      </Button>
    )
  return (
    <Sheet title={t('importers.sheetTitle', { source: t(KIND_LABEL[s.kind]) })} onClose={s.close} footer={footer} width={620}>
      {busy && (
        <div className="space-y-2 py-4">
          <div className="flex items-center gap-2 text-muted">
            <Loader2 size={14} className="animate-spin" />
            {s.progress.message || (s.stage === 'reading' ? t('importers.reading') : t('importers.applying'))}
          </div>
          <Progress value={pct} />
          <div className="truncate text-[11px] text-faint">{s.path}</div>
          {s.stage === 'reading' && <div className="text-[11px] text-faint">{t('importers.snapshotNote')}</div>}
        </div>
      )}
      {s.stage === 'preview' && s.preview && <PreviewBody p={s.preview} />}
      {s.stage === 'done' && s.run && <DoneBody run={s.run} />}
      {s.stage === 'error' && (
        <div className="space-y-3">
          <div className="flex items-start gap-2 text-err">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            {s.error}
          </div>
          {s.needsFullDiskAccess && isMac && <Button onClick={() => void native('shell.openFullDiskAccess', {})}>{t('importers.openSystemSettings')}</Button>}
        </div>
      )}
    </Sheet>
  )
}

const STATUS_LABEL: Record<ImportRunDTO['status'], MessageKey> = {
  preview: 'importers.status.preview',
  running: 'importers.status.running',
  done: 'importers.status.done',
  failed: 'importers.status.failed',
  undone: 'importers.status.undone'
}

/** Reverts a past run from its saved record (works after a restart, unlike Edit › Undo). */
async function undoRun(r: ImportRunDTO): Promise<void> {
  const c = await native('dialog.confirm', {
    message: t('importers.undoMessage', { source: t(KIND_LABEL[r.kind]), date: new Date(r.createdAt).toLocaleString(getLocale()) }),
    detail: t('importers.undoDetail'),
    buttons: [t('importers.undoImport'), t('importers.cancel')],
    destructive: true
  })
  if (c !== 0) return
  try {
    const done = await rpc('importers.undo', { runId: r.id })
    useApp.getState().toast(done.undoKept ? t('importers.undoneKept', { count: done.undoKept }) : t('importers.undone'), 'success')
  } catch (e) {
    toastError(e, 'importers.undo')
  }
  useImport.setState({ historyRev: useImport.getState().historyRev + 1 })
}

function History() {
  const rev = useImport((s) => s.historyRev)
  const [runs, setRuns] = useState<ImportRunDTO[] | null>(null)
  useEffect(() => {
    let live = true
    rpc('importers.history', { limit: 30 })
      .then((r) => live && setRuns(r))
      .catch((e: unknown) => toastError(e, 'importers.history'))
    return () => {
      live = false
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `rev` (bumped by imports / undo) is the refresh trigger, not read
  }, [rev])
  if (!runs) return null
  if (!runs.length) return <div className="text-[12px] text-faint">{t('importers.noHistory')}</div>
  return (
    <div className="divide-y divide-line rounded-md border border-line">
      {runs.map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-3 py-1.5 text-[12px]">
          <div className="w-28 shrink-0 text-muted tabular">
            {new Date(r.createdAt).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' })}
          </div>
          <div className="w-20 shrink-0">{t(KIND_LABEL[r.kind])}</div>
          <div className="min-w-0 flex-1 truncate text-muted" title={r.sourcePath}>
            {r.sourcePath}
          </div>
          <div className="shrink-0 tabular text-muted">
            {r.result ? t('importers.updated', { count: r.result.photosUpdated }) : r.preview ? t('importers.matched', { count: r.preview.matched }) : ''}
          </div>
          <div
            className={`w-16 shrink-0 text-right ${r.status === 'failed' ? 'text-err' : r.status === 'done' ? 'text-ok' : 'text-faint'}`}
            title={r.error ?? undefined}
          >
            {t(STATUS_LABEL[r.status])}
          </div>
          {r.preview && r.preview.unmatched > 0 && (
            <Button size="sm" variant="ghost" title={t('importers.copyUnmatched')} onClick={() => void copyLines(r.preview?.unmatchedPaths ?? [])}>
              <Copy size={12} />
            </Button>
          )}
          {r.canUndo && (
            <Button size="sm" variant="ghost" title={t('importers.undoThis')} onClick={() => void undoRun(r)}>
              <Undo2 size={12} />
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

function SourceButtons() {
  const sources: { kind: ImportKind; icon: typeof Database; hint: MessageKey }[] = [
    { kind: 'lightroom', icon: FolderInput, hint: 'importers.hintLightroom' },
    { kind: 'digikam', icon: Database, hint: 'importers.hintDigikam' },
    // Photos.app libraries exist only on macOS.
    ...(isMac ? [{ kind: 'applephotos' as const, icon: Images, hint: 'importers.hintApplePhotos' as const }] : [])
  ]
  return (
    <div className="grid grid-cols-2 gap-2">
      {sources.map(({ kind, icon: Icon, hint }) => (
        <button
          key={kind}
          onClick={() => void startImport(kind)}
          className="flex items-start gap-3 rounded-md border border-line bg-panel-2 p-3 text-left hover:bg-elev"
        >
          <Icon size={18} className="mt-0.5 shrink-0 text-muted" />
          <div>
            <div className="font-medium">{t('importers.fromSource', { source: t(KIND_LABEL[kind]) })}</div>
            <div className="text-[11px] text-muted">{t(hint)}</div>
          </div>
        </button>
      ))}
    </div>
  )
}

/** Settings ▸ Import section. */
export function ImportSettings() {
  return (
    <div className="space-y-3">
      <div className="text-[12px] text-muted">{t('importers.intro')}</div>
      <SourceButtons />
      <div className={cx('pt-1', HEADING)}>{t('importers.history')}</div>
      <History />
      <ImportSheet />
    </div>
  )
}

/** Center view for File ▸ Import. */
export function ImportView() {
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-[15px] font-semibold">{t('importers.viewTitle')}</h1>
        <ImportSettings />
      </div>
    </div>
  )
}
