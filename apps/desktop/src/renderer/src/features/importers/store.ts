import { create } from 'zustand'
import { t, type MessageKey } from '@shared/i18n'
import type { ImportKind, ImportOptions, ImportPreviewDTO, ImportRunDTO } from '@shared/contract/importers'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

export type Stage = 'idle' | 'reading' | 'preview' | 'applying' | 'done' | 'error'

interface ImportState {
  stage: Stage
  kind: ImportKind
  path: string
  preview: ImportPreviewDTO | null
  run: ImportRunDTO | null
  error: string | null
  /** The error is macOS refusing access: offer to open System Settings › Full Disk Access. */
  needsFullDiskAccess: boolean
  options: ImportOptions
  progress: { done: number; total: number; message: string }
  /** Bumped whenever history may have changed. */
  historyRev: number
  setOption<K extends keyof ImportOptions>(k: K, v: ImportOptions[K]): void
  close(): void
}

export const DEFAULT_OPTIONS: ImportOptions = { metadata: true, overwrite: false, keywords: true, collections: true, faces: true, location: true }

export const useImport = create<ImportState>((set, get) => ({
  stage: 'idle',
  kind: 'lightroom',
  path: '',
  preview: null,
  run: null,
  error: null,
  needsFullDiskAccess: false,
  options: DEFAULT_OPTIONS,
  progress: { done: 0, total: 0, message: '' },
  historyRev: 0,
  setOption: (k, v) => set({ options: { ...get().options, [k]: v } }),
  close: () => {
    if (get().stage === 'reading' || get().stage === 'applying') return
    set({ stage: 'idle', preview: null, run: null, error: null, needsFullDiskAccess: false })
  }
}))

export const KIND_LABEL: Record<ImportKind | 'xmp', MessageKey> = {
  lightroom: 'importers.kind.lightroom',
  digikam: 'importers.kind.digikam',
  applephotos: 'importers.kind.applephotos',
  xmp: 'importers.kind.xmp'
}

const FILTERS: Record<Exclude<ImportKind, 'applephotos'>, { name: MessageKey; extensions: string[] }[]> = {
  lightroom: [{ name: 'importers.filterLightroom', extensions: ['lrcat'] }],
  digikam: [{ name: 'importers.filterDigikam', extensions: ['db'] }]
}

/** macOS refused to read the source (core sends `details.fullDiskAccess`). */
const needsFullDiskAccess = (e: unknown): boolean =>
  !!e && typeof e === 'object' && 'details' in e && !!e.details && typeof e.details === 'object' && 'fullDiskAccess' in e.details

function showError(op: string, e: unknown): void {
  // Shown in the sheet (stage 'error').
  reportError(op, e)
  useImport.setState({ stage: 'error', error: errMessage(e), needsFullDiskAccess: needsFullDiskAccess(e), historyRev: useImport.getState().historyRev + 1 })
}

function pickSource(kind: ImportKind) {
  if (kind === 'applephotos') return native('dialog.openPhotosLibrary', {})
  return native('dialog.openFile', {
    title: kind === 'lightroom' ? t('importers.chooseLightroom') : t('importers.chooseDigikam'),
    filters: FILTERS[kind].map((f) => ({ ...f, name: t(f.name) }))
  })
}

/** Pick a catalog file (or Photos library), then read + match it (dry run). The sheet shows the result. */
export async function startImport(kind: ImportKind): Promise<void> {
  const st = useImport.getState()
  if (st.stage === 'reading' || st.stage === 'applying') return
  const tok = await pickSource(kind)
  if (!tok) return
  useImport.setState({
    stage: 'reading',
    kind,
    path: tok.path,
    preview: null,
    run: null,
    error: null,
    needsFullDiskAccess: false,
    options: { ...DEFAULT_OPTIONS, collections: kind !== 'digikam' },
    progress: { done: 0, total: 0, message: t('importers.reading') }
  })
  try {
    const preview = await rpc('importers.preview', { kind, pathToken: tok.token })
    useImport.setState({ stage: 'preview', preview, historyRev: useImport.getState().historyRev + 1 })
  } catch (e) {
    showError('importers.preview', e)
  }
}

/**
 * Apple Photos preview: add the library's originals as a read-only library folder (`add`), or wait for its scan, then
 * match again. The sheet shows the scan progress meanwhile.
 */
export async function refreshLibrary(add: boolean): Promise<void> {
  const { preview, stage } = useImport.getState()
  if (!preview || stage !== 'preview') return
  useImport.setState({ stage: 'reading', progress: { done: 0, total: 0, message: t('importers.reading') } })
  try {
    const next = await rpc(add ? 'importers.addLibraryRoot' : 'importers.rematch', { runId: preview.runId })
    useImport.setState({ stage: 'preview', preview: next, historyRev: useImport.getState().historyRev + 1 })
  } catch (e) {
    showError(add ? 'importers.addLibraryRoot' : 'importers.rematch', e)
  }
}

export async function applyImport(): Promise<void> {
  const { preview, options, kind } = useImport.getState()
  if (!preview) return
  useImport.setState({ stage: 'applying', progress: { done: 0, total: preview.matched, message: t('importers.applying') } })
  try {
    const run = await rpc('importers.apply', { runId: preview.runId, options })
    useImport.setState({ stage: 'done', run, historyRev: useImport.getState().historyRev + 1 })
    if (run.status === 'done')
      useApp.getState().toast(t('importers.imported', { source: t(KIND_LABEL[kind]), count: run.result?.photosUpdated ?? 0 }), 'success', {
        label: t('importers.undo'),
        run: () => void undoLastImport().catch((e: unknown) => toastError(e, 'importers.undo'))
      })
  } catch (e) {
    showError('importers.apply', e)
  }
}

async function undoLastImport(): Promise<void> {
  const r = await rpc('edit.undo', {})
  if (r) useApp.getState().toast(t('importers.undid', { label: r.label }))
  useImport.setState({ historyRev: useImport.getState().historyRev + 1 })
}

let listening = false
export function listenProgress(): void {
  if (listening) return
  listening = true
  onEvent('import.progress', (p) => {
    const st = useImport.getState()
    if (st.stage === 'reading' || st.stage === 'applying') useImport.setState({ progress: { done: p.done, total: p.total, message: p.message } })
  })
}
