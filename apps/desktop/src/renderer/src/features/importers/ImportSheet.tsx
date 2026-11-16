import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Copy, Database, FolderInput, Loader2, Undo2 } from 'lucide-react'
import type { ImportKind, ImportOptions, ImportPreviewDTO, ImportRunDTO } from '@shared/contract/importers'
import { native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, HEADING, Progress, Sheet, Toggle, cx } from '../../components/ui'
import { KIND_LABEL, applyImport, startImport, useImport } from './store'

const n = (v: number) => v.toLocaleString()

async function copyLines(lines: string[]): Promise<void> {
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    useApp.getState().toast(`Copied ${n(lines.length)} ${lines.length === 1 ? 'path' : 'paths'}`)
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
        <div className="flex-1 text-[12px] text-muted">
          {n(total)} not found in your library{truncated ? ` (first ${n(paths.length)} listed)` : ''} — add their folders, then import again.
        </div>
        <Button size="sm" variant="ghost" onClick={() => void copyLines(paths)}>
          <Copy size={12} /> Copy
        </Button>
      </div>
      <pre className="max-h-32 overflow-auto rounded-md border border-line bg-bg p-2 text-[11px] leading-4 text-muted select-text">
        {paths.slice(0, 500).join('\n')}
      </pre>
    </div>
  )
}

function PreviewBody({ p }: { p: ImportPreviewDTO }) {
  const isLr = p.kind === 'lightroom'
  const conflicts = p.ratings.conflict + p.labels.conflict + p.flags.conflict + p.text.conflict
  const unmapped = Object.entries(p.unmappedLabels)
  return (
    <div className="space-y-3">
      <div className="truncate text-[12px] text-muted" title={p.sourcePath}>
        {p.sourcePath}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="photos matched" value={p.matched} detail={`of ${n(p.images)}${p.matchedByName ? ` · ${n(p.matchedByName)} by name` : ''}`} />
        <Stat label="keywords" value={p.keywords} detail={`${n(p.keywordAssignments)} assignments`} />
        <Stat label="named faces" value={p.faces} detail={`${n(p.people)} people`} />
        <Stat label="ratings" value={p.ratings.fill} detail={p.ratings.conflict ? `${n(p.ratings.conflict)} differ` : 'to fill'} />
        <Stat
          label="labels & flags"
          value={p.labels.fill + p.flags.fill}
          detail={p.labels.conflict + p.flags.conflict ? `${n(p.labels.conflict + p.flags.conflict)} differ` : 'to fill'}
        />
        {isLr ? (
          <Stat label="collections" value={p.collections} detail={`${n(p.collectionItems)} photos`} />
        ) : (
          <Stat label="titles & captions" value={p.text.fill} detail={p.text.conflict ? `${n(p.text.conflict)} differ` : 'to fill'} />
        )}
      </div>
      <div className="rounded-md border border-line px-3 py-1">
        <OptionRow k="metadata" label="Ratings, color labels, picks/rejects, titles & captions" />
        <OptionRow
          k="overwrite"
          label="Overwrite values already set in CK Viewer"
          hint={conflicts ? `${n(conflicts)} values differ; off keeps yours and only fills empty ones.` : 'Off keeps your values and only fills empty ones.'}
        />
        <OptionRow k="keywords" label="Keywords (with hierarchy)" />
        <OptionRow
          k="collections"
          label={`Collections as albums under “Imported from ${isLr ? 'Lightroom' : 'digiKam'}”`}
          disabled={!isLr}
          hint={isLr ? undefined : 'digiKam albums are folders on disk — browse them under Folders.'}
        />
        <OptionRow k="faces" label="Named faces as people (seeds face recognition)" />
      </div>
      {unmapped.length > 0 && (
        <div className="flex items-start gap-2 text-[12px] text-warn">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          Labels without an equivalent are skipped: {unmapped.map(([k, v]) => `${k} (${n(v)})`).join(', ')}.
        </div>
      )}
      {p.notes.map((note) => (
        <div key={note} className="text-[12px] text-muted">
          {note}
        </div>
      ))}
      <UnmatchedList paths={p.unmatchedPaths} total={p.unmatched} truncated={p.unmatchedTruncated} />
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
        {run.status === 'done'
          ? 'Import finished. Edit ▸ Undo reverts the whole import.'
          : `Import stopped: ${run.error ?? 'unknown error'}. Changes made so far can be undone.`}
      </div>
      {r && (
        <div className="grid grid-cols-3 gap-2">
          <Stat label="photos updated" value={r.photosUpdated} />
          <Stat label="ratings / labels / flags" value={r.ratings + r.labels + r.flags} detail={`${n(r.text)} titles & captions`} />
          <Stat label="keywords assigned" value={r.tagsAssigned} detail={`${n(r.tagsCreated)} new tags`} />
          <Stat label="albums created" value={r.albumsCreated} detail={`${n(r.albumItems)} photos added`} />
          <Stat label="faces" value={r.faces} detail={`${n(r.peopleCreated)} new people`} />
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
        <Button onClick={s.close}>Cancel</Button>
        <Button variant="primary" disabled={!s.preview?.matched} onClick={() => void applyImport()}>
          Import {s.preview ? n(s.preview.matched) : ''} photos
        </Button>
      </>
    ) : busy ? null : (
      <Button variant="primary" onClick={s.close}>
        Close
      </Button>
    )
  return (
    <Sheet title={`Import from ${KIND_LABEL[s.kind]}`} onClose={s.close} footer={footer} width={620}>
      {busy && (
        <div className="space-y-2 py-4">
          <div className="flex items-center gap-2 text-muted">
            <Loader2 size={14} className="animate-spin" />
            {s.progress.message || (s.stage === 'reading' ? 'Reading catalog…' : 'Applying…')}
          </div>
          <Progress value={pct} />
          <div className="truncate text-[11px] text-faint">{s.path}</div>
          {s.stage === 'reading' && <div className="text-[11px] text-faint">The catalog is read from a private snapshot and never modified.</div>}
        </div>
      )}
      {s.stage === 'preview' && s.preview && <PreviewBody p={s.preview} />}
      {s.stage === 'done' && s.run && <DoneBody run={s.run} />}
      {s.stage === 'error' && (
        <div className="flex items-start gap-2 text-err">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          {s.error}
        </div>
      )}
    </Sheet>
  )
}

const STATUS_LABEL: Record<ImportRunDTO['status'], string> = {
  preview: 'Previewed',
  running: 'Running',
  done: 'Imported',
  failed: 'Failed',
  undone: 'Undone'
}

/** Reverts a past run from its saved record (works after a restart, unlike Edit › Undo). */
async function undoRun(r: ImportRunDTO): Promise<void> {
  const c = await native('dialog.confirm', {
    message: `Undo the ${r.kind === 'xmp' ? 'XMP' : KIND_LABEL[r.kind]} import from ${new Date(r.createdAt).toLocaleString()}?`,
    detail:
      'Ratings, labels, picks, titles and captions return to their values before the import; keywords, albums and named faces it added are removed. Changes you made to the same photos afterwards are overwritten for those fields.',
    buttons: ['Undo Import', 'Cancel'],
    destructive: true
  })
  if (c !== 0) return
  try {
    await rpc('importers.undo', { runId: r.id })
    useApp.getState().toast('Import undone', 'success')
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
  if (!runs.length) return <div className="text-[12px] text-faint">No imports yet.</div>
  return (
    <div className="divide-y divide-line rounded-md border border-line">
      {runs.map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-3 py-1.5 text-[12px]">
          <div className="w-28 shrink-0 text-muted tabular">{new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</div>
          <div className="w-20 shrink-0">{r.kind === 'xmp' ? 'XMP' : KIND_LABEL[r.kind]}</div>
          <div className="min-w-0 flex-1 truncate text-muted" title={r.sourcePath}>
            {r.sourcePath}
          </div>
          <div className="shrink-0 tabular text-muted">
            {r.result ? `${n(r.result.photosUpdated)} updated` : r.preview ? `${n(r.preview.matched)} matched` : ''}
          </div>
          <div
            className={`w-16 shrink-0 text-right ${r.status === 'failed' ? 'text-err' : r.status === 'done' ? 'text-ok' : 'text-faint'}`}
            title={r.error ?? undefined}
          >
            {STATUS_LABEL[r.status]}
          </div>
          {r.preview && r.preview.unmatched > 0 && (
            <Button size="sm" variant="ghost" title="Copy unmatched paths" onClick={() => void copyLines(r.preview?.unmatchedPaths ?? [])}>
              <Copy size={12} />
            </Button>
          )}
          {r.canUndo && (
            <Button size="sm" variant="ghost" title="Undo this import" onClick={() => void undoRun(r)}>
              <Undo2 size={12} />
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

function SourceButtons() {
  const sources: { kind: ImportKind; icon: typeof Database; hint: string }[] = [
    { kind: 'lightroom', icon: FolderInput, hint: '.lrcat — ratings, labels, picks, keywords, collections, named faces' },
    { kind: 'digikam', icon: Database, hint: 'digikam4.db — ratings, labels, picks, tags, named faces' }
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
            <div className="font-medium">From {KIND_LABEL[kind]}…</div>
            <div className="text-[11px] text-muted">{hint}</div>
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
      <div className="text-[12px] text-muted">
        Bring ratings, labels, keywords, collections and named faces over from another catalog. Source catalogs are only read, never modified; photos must
        already be in your library (matched by path, or by file name + date/size if the library moved).
      </div>
      <SourceButtons />
      <div className={cx('pt-1', HEADING)}>History</div>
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
        <h1 className="text-[15px] font-semibold">Import from another photo manager</h1>
        <ImportSettings />
      </div>
    </div>
  )
}
