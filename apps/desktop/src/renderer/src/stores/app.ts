import { create } from 'zustand'
import type { Source, RuleNode, SortKey } from '@shared/query'
import type { JobDTO, SelectionDTO } from '@shared/types'

/**
 * UI state (ADR-016: Zustand for UI state). Selection is a descriptor: `all` + exclusions, or explicit ids,
 * so selecting 100k photos never materialises ids in the renderer.
 */

export type Layout = 'grid' | 'list' | 'timeline'
/** Center-panel views. Feature modules register components for their keys in views.tsx. */
export type View =
  | 'browse'
  | 'people'
  | 'person'
  | 'cluster'
  | 'review'
  | 'map'
  | 'events'
  | 'duplicates'
  | 'settings'
  | 'tags'
  | 'import'
  | 'culling'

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
}

const ALL: Source = { kind: 'builtin', key: 'all' }
let toastSeq = 1

const persisted = (() => {
  try {
    return JSON.parse(localStorage.getItem('ck.ui') ?? '{}') as Partial<Pick<AppState, 'thumbSize' | 'square' | 'sidebar' | 'inspector' | 'layout'>>
  } catch {
    return {}
  }
})()

export const useApp = create<AppState>((set, get) => ({
  nav: { view: 'browse', source: ALL, label: 'All Photos' },
  back: [],
  forward: [],
  layout: persisted.layout ?? 'grid',
  filters: null,
  search: '',
  sort: null,
  queryId: null,
  total: 0,
  queryLabel: null,
  tilesRev: 0,
  sel: { all: false, ids: new Set(), exclude: new Set(), anchor: null },
  focusIndex: 0,
  focusId: null,
  thumbSize: persisted.thumbSize ?? 180,
  square: persisted.square ?? true,
  sidebar: persisted.sidebar ?? true,
  inspector: persisted.inspector ?? true,
  filterBar: false,
  viewerOpen: false,
  jobs: [],
  jobCenter: false,
  toasts: [],
  palette: false,
  shortcuts: false,

  go(nav, push = true) {
    const cur = get().nav
    const next: Nav = { view: nav.view ?? 'browse', source: nav.source ?? cur.source, label: nav.label ?? cur.label, params: nav.params }
    set({
      nav: next,
      back: push ? [...get().back.slice(-50), cur] : get().back,
      forward: push ? [] : get().forward,
      sel: { all: false, ids: new Set(), exclude: new Set(), anchor: null },
      focusIndex: 0,
      focusId: null,
      viewerOpen: false,
      ...(next.view === 'browse' && (nav.source || nav.label) ? { search: '', filters: null } : {})
    })
  },
  goBack() {
    const b = get().back
    if (!b.length) return
    set({ nav: b[b.length - 1], back: b.slice(0, -1), forward: [get().nav, ...get().forward], viewerOpen: false })
  },
  goForward() {
    const f = get().forward
    if (!f.length) return
    set({ nav: f[0], forward: f.slice(1), back: [...get().back, get().nav], viewerOpen: false })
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
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) })
}))

useApp.subscribe((s) => {
  localStorage.setItem(
    'ck.ui',
    JSON.stringify({ thumbSize: s.thumbSize, square: s.square, sidebar: s.sidebar, inspector: s.inspector, layout: s.layout })
  )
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
