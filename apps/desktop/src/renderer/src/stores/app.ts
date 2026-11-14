import { create } from 'zustand'
import type { Source, RuleNode, SortKey } from '@shared/query'
import type { JobDTO, SelectionDTO } from '@shared/types'
import type { ViewPrefs } from '@shared/contract/settings'
import { rpc, errMessage } from '../lib/rpc'
import { prefsFor, rememberPrefs, samePrefs, sourceKey, type SessionSnapshot, type ViewKey, type ViewMemory } from './session'

/**
 * UI state (ADR-016: Zustand for UI state). Selection is a descriptor: `all` + exclusions, or explicit ids,
 * so selecting 100k photos never materialises ids in the renderer.
 */

export type Layout = 'grid' | 'list' | 'timeline'
/** Grid tile styles: cropped squares, whole image in square cells, justified rows, masonry columns. */
export type TileStyle = 'square' | 'fit' | 'justified' | 'masonry'
export const TILE_STYLES: TileStyle[] = ['square', 'fit', 'justified', 'masonry']
/** When tile overlays (name, stars, label, badges) show. */
export type OverlayMode = 'always' | 'hover' | 'never'
/** Browse preview layout: none, pane beside / below the grid, or filmstrip mode (big preview + strip). */
export type PreviewPane = 'off' | 'right' | 'bottom' | 'filmstrip'
export const PREVIEW_PANES: PreviewPane[] = ['off', 'right', 'bottom', 'filmstrip']
/** Center-panel views (keys listed in stores/session.ts VIEW_KEYS). Feature modules register components for their keys. */
export type View = ViewKey

export interface Nav {
  view: View
  source: Source
  label: string
  params?: Record<string, unknown>
}

export interface Toast {
  id: number
  message: string
  kind: 'info' | 'error' | 'success'
  action?: { label: string; run: () => void }
}

interface Selection {
  all: boolean
  ids: Set<number>
  /** With all=true: excluded ids. */
  exclude: Set<number>
  anchor: number | null
}

/** Ask the sidebar to expand a root and these ancestor folders (keyboard folder navigation, Go to). */
export interface SidebarReveal {
  rootId: number
  folderIds: number[]
  seq: number
}

/** Focus / selection / scroll position of a restored session, applied once its first query has opened. */
export type PendingRestore = Pick<SessionSnapshot, 'focusId' | 'sel' | 'anchorId'>

export interface AppState {
  nav: Nav
  back: Nav[]
  forward: Nav[]
  layout: Layout
  filters: RuleNode | null
  search: string
  sort: { key: SortKey; dir: 'asc' | 'desc' } | null
  queryId: string | null
  total: number
  queryLabel: string | null
  /** Bumped to force tile reload. */
  tilesRev: number
  sel: Selection
  focusIndex: number
  focusId: number | null
  thumbSize: number
  square: boolean
  sidebar: boolean
  inspector: boolean
  filterBar: boolean
  viewerOpen: boolean
  jobs: JobDTO[]
  jobCenter: boolean
  toasts: Toast[]
  palette: boolean
  shortcuts: boolean
  /** Grid tile style; `square` mirrors `tileStyle !== 'fit'` (cover-cropped cells) for uniform-cell layouts (timeline). */
  tileStyle: TileStyle
  tileOverlays: OverlayMode
  showNames: boolean
  /** Hover a video / Live Photo tile for 600 ms to play a muted preview. */
  hoverScrub: boolean
  previewPane: PreviewPane
  /** Preview pane size in px (width for right, height for bottom). */
  previewSize: number
  quickLook: boolean
  /** Viewer / Quick Look step through every photo even when 2+ are selected. */
  stepAll: boolean
  goto: boolean
  sidebarReveal: SidebarReveal | null
  /** Launch finished (start screen / session applied, settings loaded): queries may open. */
  booted: boolean
  pendingRestore: PendingRestore | null
  /** View options per folder/root source (catalog setting `view.perSource`). */
  viewMemory: ViewMemory
  /** "Use as Default for All Folders" (catalog setting `view.folderDefault`). */
  folderDefault: ViewPrefs | null
  /** View options of every non-folder source (All Photos, albums, people, …). */
  generalView: ViewPrefs
  /** First-run tour overlay is showing. */
  tour: boolean

  go(nav: Partial<Nav> & { source?: Source }, push?: boolean): void
  goBack(): void
  goForward(): void
  setLayout(l: Layout): void
  setFilters(f: RuleNode | null): void
  setSearch(s: string): void
  setSort(s: AppState['sort']): void
  setQuery(id: string | null, total: number, label?: string | null): void
  select(id: number, index: number, mode: 'single' | 'toggle' | 'range', rangeIds?: number[]): void
  selectAll(): void
  selectNone(): void
  setFocus(index: number, id: number | null): void
  set<K extends keyof AppState>(k: K, v: AppState[K]): void
  toast(message: string, kind?: Toast['kind'], action?: Toast['action']): void
  dismissToast(id: number): void
  setTileStyle(s: TileStyle): void
  reveal(rootId: number, folderIds: number[]): void
  /** Launch with a saved session: navigation, layout, sort, filters, search now; focus/selection/scroll once the query is open. */
  restoreSession(snap: SessionSnapshot): void
  setViewMemory(memory: ViewMemory, folderDefault: ViewPrefs | null): void
  /** Current view options become the default for every folder (per-folder memories are cleared; undoable). */
  makeFolderDefault(): void
}

const ALL: Source = { kind: 'builtin', key: 'all' }
let toastSeq = 1

const persisted = (() => {
  try {
    return JSON.parse(localStorage.getItem('ck.ui') ?? '{}') as Partial<
      Pick<
        AppState,
        | 'thumbSize'
        | 'square'
        | 'sidebar'
        | 'inspector'
        | 'layout'
        | 'tileStyle'
        | 'tileOverlays'
        | 'showNames'
        | 'hoverScrub'
        | 'previewPane'
        | 'previewSize'
        | 'stepAll'
      > & { general: unknown }
    >
  } catch {
    return {}
  }
})()

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback)
const persistedStyle = pick(persisted.tileStyle, TILE_STYLES, persisted.square === false ? 'fit' : 'square')
const initialLayout = pick(persisted.layout, ['grid', 'list', 'timeline'] as const, 'grid')
const initialThumb = typeof persisted.thumbSize === 'number' ? Math.max(64, Math.min(480, Math.round(persisted.thumbSize))) : 180
const initialGeneral = ((): ViewPrefs => {
  const g = persisted.general
  const fallback: ViewPrefs = { layout: initialLayout, sort: null, tileStyle: persistedStyle, thumbSize: initialThumb }
  if (!g || typeof g !== 'object') return fallback
  const v = g as Partial<ViewPrefs>
  return {
    layout: pick(v.layout, ['grid', 'list', 'timeline'] as const, fallback.layout),
    sort: v.sort && typeof v.sort === 'object' && typeof v.sort.key === 'string' ? v.sort : null,
    tileStyle: pick(v.tileStyle, TILE_STYLES, fallback.tileStyle),
    thumbSize: typeof v.thumbSize === 'number' ? Math.max(64, Math.min(480, Math.round(v.thumbSize))) : fallback.thumbSize
  }
})()
let revealSeq = 1

const prefsOf = (s: Pick<AppState, 'layout' | 'sort' | 'tileStyle' | 'thumbSize'>): ViewPrefs => ({
  layout: s.layout,
  sort: s.sort,
  tileStyle: s.tileStyle,
  thumbSize: Math.max(64, Math.min(480, Math.round(s.thumbSize)))
})
const sameSource = (a: Source, b: Source) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** State fields that switch view options when navigation lands on another source. */
function prefsPatch(s: AppState, source: Source): Partial<AppState> {
  if (sameSource(source, s.nav.source)) return {}
  const p = prefsFor(source, s.viewMemory, s.folderDefault, s.generalView)
  return samePrefs(p, prefsOf(s)) ? {} : { layout: p.layout, sort: p.sort, tileStyle: p.tileStyle, square: p.tileStyle !== 'fit', thumbSize: p.thumbSize }
}

export const useApp = create<AppState>((set, get) => ({
  nav: { view: 'browse', source: ALL, label: 'All Photos' },
  back: [],
  forward: [],
  layout: initialGeneral.layout,
  filters: null,
  search: '',
  sort: initialGeneral.sort,
  queryId: null,
  total: 0,
  queryLabel: null,
  tilesRev: 0,
  sel: { all: false, ids: new Set(), exclude: new Set(), anchor: null },
  focusIndex: 0,
  focusId: null,
  thumbSize: initialGeneral.thumbSize,
  square: initialGeneral.tileStyle !== 'fit',
  sidebar: persisted.sidebar ?? true,
  inspector: persisted.inspector ?? true,
  filterBar: false,
  viewerOpen: false,
  jobs: [],
  jobCenter: false,
  toasts: [],
  palette: false,
  shortcuts: false,
  tileStyle: initialGeneral.tileStyle,
  tileOverlays: pick(persisted.tileOverlays, ['always', 'hover', 'never'] as const, 'always'),
  showNames: persisted.showNames === true,
  hoverScrub: persisted.hoverScrub !== false,
  previewPane: pick(persisted.previewPane, PREVIEW_PANES, 'off'),
  previewSize: typeof persisted.previewSize === 'number' ? Math.max(200, Math.min(1400, persisted.previewSize)) : 420,
  quickLook: false,
  stepAll: persisted.stepAll === true,
  goto: false,
  sidebarReveal: null,
  booted: false,
  pendingRestore: null,
  viewMemory: {},
  folderDefault: null,
  generalView: initialGeneral,
  tour: false,

  go(nav, push = true) {
    const s = get()
    const cur = s.nav
    const next: Nav = { view: nav.view ?? 'browse', source: nav.source ?? cur.source, label: nav.label ?? cur.label, params: nav.params }
    set({
      nav: next,
      back: push ? [...s.back.slice(-50), cur] : s.back,
      forward: push ? [] : s.forward,
      sel: { all: false, ids: new Set(), exclude: new Set(), anchor: null },
      focusIndex: 0,
      focusId: null,
      viewerOpen: false,
      quickLook: false,
      pendingRestore: null,
      ...prefsPatch(s, next.source),
      ...(next.view === 'browse' && (nav.source || nav.label) ? { search: '', filters: null } : {})
    })
  },
  goBack() {
    const s = get()
    const b = s.back
    if (!b.length) return
    const to = b[b.length - 1]
    set({
      nav: to,
      back: b.slice(0, -1),
      forward: [s.nav, ...s.forward],
      viewerOpen: false,
      quickLook: false,
      pendingRestore: null,
      ...prefsPatch(s, to.source)
    })
  },
  goForward() {
    const s = get()
    const f = s.forward
    if (!f.length) return
    const to = f[0]
    set({ nav: to, forward: f.slice(1), back: [...s.back, s.nav], viewerOpen: false, quickLook: false, pendingRestore: null, ...prefsPatch(s, to.source) })
  },
  setLayout: (layout) => set({ layout, nav: get().nav.view === 'browse' ? get().nav : { ...get().nav, view: 'browse' } }),
  setFilters: (filters) => set({ filters }),
  setSearch: (search) => set({ search }),
  setSort: (sort) => set({ sort }),
  setQuery: (queryId, total, label = null) => set({ queryId, total, queryLabel: label, tilesRev: get().tilesRev + 1 }),
  select(id, index, mode, rangeIds) {
    const s = get().sel
    if (mode === 'single') set({ sel: { all: false, ids: new Set([id]), exclude: new Set(), anchor: index } })
    else if (mode === 'toggle') {
      if (s.all) {
        const exclude = new Set(s.exclude)
        if (exclude.has(id)) exclude.delete(id)
        else exclude.add(id)
        set({ sel: { ...s, exclude, anchor: index } })
      } else {
        const ids = new Set(s.ids)
        if (ids.has(id)) ids.delete(id)
        else ids.add(id)
        set({ sel: { ...s, ids, anchor: index } })
      }
    } else if (rangeIds) set({ sel: { all: false, ids: new Set([...(s.all ? [] : s.ids), ...rangeIds]), exclude: new Set(), anchor: s.anchor } })
    set({ focusIndex: index, focusId: id })
  },
  selectAll: () => set({ sel: { all: true, ids: new Set(), exclude: new Set(), anchor: null } }),
  selectNone: () => set({ sel: { all: false, ids: new Set(), exclude: new Set(), anchor: null } }),
  setFocus: (focusIndex, focusId) => set({ focusIndex, focusId }),
  set: (k, v) => set({ [k]: v } as Partial<AppState>),
  toast(message, kind = 'info', action) {
    const id = toastSeq++
    set({ toasts: [...get().toasts.slice(-2), { id, message, kind, action }] })
    setTimeout(() => get().dismissToast(id), action ? 6000 : 4000)
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setTileStyle: (tileStyle) => set({ tileStyle, square: tileStyle !== 'fit' }),
  reveal: (rootId, folderIds) => set({ sidebarReveal: { rootId, folderIds, seq: revealSeq++ } }),
  restoreSession(snap) {
    const s = get()
    const p = prefsFor(snap.nav.source, s.viewMemory, s.folderDefault, s.generalView)
    set({
      nav: { view: snap.nav.view, source: snap.nav.source, label: snap.nav.label, params: snap.nav.params },
      layout: snap.layout,
      sort: snap.sort,
      tileStyle: p.tileStyle,
      square: p.tileStyle !== 'fit',
      thumbSize: p.thumbSize,
      filters: snap.filters,
      search: snap.search,
      filterBar: !!snap.filters,
      pendingRestore: { focusId: snap.focusId, sel: snap.sel, anchorId: snap.anchorId }
    })
  },
  setViewMemory: (viewMemory, folderDefault) => set({ viewMemory, folderDefault }),
  makeFolderDefault() {
    const s = get()
    const prev = { memory: s.viewMemory, folderDefault: s.folderDefault }
    const def = prefsOf(s)
    set({ folderDefault: def, viewMemory: {} })
    saveViewSettings({}, def)
    s.toast('These view options are now the default for all folders', 'success', {
      label: 'Undo',
      run: () => {
        useApp.setState({ viewMemory: prev.memory, folderDefault: prev.folderDefault })
        saveViewSettings(prev.memory, prev.folderDefault)
      }
    })
  }
}))

function saveViewSettings(memory: ViewMemory, folderDefault: ViewPrefs | null): void {
  void Promise.all([
    rpc('settings.set', { key: 'view.perSource', value: memory }),
    rpc('settings.set', { key: 'view.folderDefault', value: folderDefault })
  ]).catch((e) => useApp.getState().toast(errMessage(e), 'error'))
}

let memoryTimer: ReturnType<typeof setTimeout> | null = null

useApp.subscribe((s, prev) => {
  localStorage.setItem(
    'ck.ui',
    JSON.stringify({
      thumbSize: s.generalView.thumbSize,
      square: s.square,
      sidebar: s.sidebar,
      inspector: s.inspector,
      layout: s.generalView.layout,
      tileStyle: s.generalView.tileStyle,
      tileOverlays: s.tileOverlays,
      showNames: s.showNames,
      hoverScrub: s.hoverScrub,
      previewPane: s.previewPane,
      previewSize: s.previewSize,
      stepAll: s.stepAll,
      general: s.generalView
    })
  )
  // A change of layout / sort / tile style / size while staying on a source: remember it for that folder (or generally).
  if (!s.booted || !sameSource(s.nav.source, prev.nav.source)) return
  const p = prefsOf(s)
  if (samePrefs(p, prefsOf(prev))) return
  const key = sourceKey(s.nav.source)
  if (!key) {
    if (!samePrefs(p, s.generalView)) useApp.setState({ generalView: p })
    return
  }
  useApp.setState({ viewMemory: rememberPrefs(s.viewMemory, key, p) })
  clearTimeout(memoryTimer ?? undefined)
  memoryTimer = setTimeout(() => {
    memoryTimer = null
    void rpc('settings.set', { key: 'view.perSource', value: useApp.getState().viewMemory }).catch(() => undefined)
  }, 800)
})

export function isSelected(s: Selection, id: number): boolean {
  return s.all ? !s.exclude.has(id) : s.ids.has(id)
}

export function selectionCount(s: AppState): number {
  return s.sel.all ? s.total - s.sel.exclude.size : s.sel.ids.size
}

/** Selection descriptor for Core; falls back to the focused photo when nothing is selected. */
export function selectionDto(s: AppState = useApp.getState()): SelectionDTO | null {
  if (s.sel.all && s.queryId) return { queryId: s.queryId, all: true, include: [], exclude: [...s.sel.exclude] }
  if (s.sel.ids.size) return { include: [...s.sel.ids] }
  if (s.focusId !== null) return { include: [s.focusId] }
  return null
}
