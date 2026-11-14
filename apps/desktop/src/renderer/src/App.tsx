import { useEffect, useRef, type DragEvent } from 'react'
import type { QuerySpec } from '@shared/query'
import type { Settings } from '@shared/contract'
import { onEvent, rpc } from './lib/rpc'
import { tiles } from './lib/tiles'
import {
  addDroppedFolder,
  addFolder,
  redoAction,
  revealFocused,
  setFlag,
  setHidden,
  setLabel,
  setRating,
  toggleFavorite,
  trashSelection,
  undoAction
} from './lib/actions'
import { selectionCount, useApp, type AppState } from './stores/app'
import { parseSession, serializeSession, SESSION_KEY, startupPlan } from './stores/session'
import { initFeatures, runCommand, viewFor } from './features'
import { Toolbar, FilterBar } from './components/Toolbar'
import { Sidebar, focusSidebar } from './components/Sidebar'
import { Grid, gridMetrics } from './components/Grid'
import { Inspector } from './components/Inspector'
import { StatusBar, Toasts } from './components/StatusBar'
import { Viewer } from './components/Viewer'
import { FirstRun } from './components/FirstRun'
import { Empty, Button } from './components/ui'
import { COMMAND_EVENT } from './features/viewer/Palette'
import { SemanticResultsHeader } from './features/search'
import { isTypingTarget } from './lib/dom'
import { cullKeyFor } from './features/viewer/actions'
import { cycleTileStyle } from './features/viewer'
import { QuickLook } from './features/viewer/QuickLook'
import { PreviewLayout } from './features/viewer/PreviewPane'
import { stepFocus } from './features/viewer/steps'
import { GotoBar } from './features/goto/GotoBar'
import { stepFolder } from './features/goto/actions'
import { stepsSelection } from './features/goto/logic'
import { TourHost } from './features/tour'
import { openPending } from './features/finder'

initFeatures()

const STABLE_SOURCES = new Set(['folder', 'root', 'year', 'event', 'place', 'bbox', 'album', 'person', 'tag', 'cluster', 'ids', 'dupgroup'])

function specOf(s: AppState): QuerySpec {
  return {
    source: s.nav.source,
    rules: s.filters ?? undefined,
    text: s.search.trim() || undefined,
    sort: s.sort ?? undefined
  }
}

/** The center panel's photo grid / list (scroll container exposing ARIA row / column counts). */
function centerGrid(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-zone="center"] [role="grid"]')
}

/** First visible photo index (session scroll anchor when nothing is focused). Uniform grids report rows × columns; other layouts scale by the photo count. */
function firstVisibleIndex(): number | null {
  const el = centerGrid()
  const total = useApp.getState().total
  if (!el || !total || el.scrollHeight <= 0) return null
  const f = el.scrollTop / el.scrollHeight
  const cols = Number(el.getAttribute('aria-colcount')) || 0
  const rows = Number(el.getAttribute('aria-rowcount')) || 0
  const i = cols && rows ? Math.round(f * rows) * cols : Math.round(f * total)
  return Math.max(0, Math.min(total - 1, i))
}

/** Scroll the grid so `index` is at the top, once it has rendered (layouts measure a few frames after the query opens). */
function scrollToIndex(index: number, tries = 0): void {
  const el = centerGrid()
  const total = useApp.getState().total
  if (!el || !total || el.scrollHeight <= el.clientHeight + 1) {
    if (tries < 40) requestAnimationFrame(() => scrollToIndex(index, tries + 1))
    return
  }
  const cols = Number(el.getAttribute('aria-colcount')) || 0
  const rows = Number(el.getAttribute('aria-rowcount')) || 0
  el.scrollTop = (cols && rows ? Math.floor(index / cols) / rows : index / total) * el.scrollHeight
}

/** Restored session, part 2: selection (ids still in the query), focus, scroll position. Best effort. */
async function applyRestore(queryId: string): Promise<void> {
  const r = useApp.getState().pendingRestore
  if (!r) return
  useApp.setState({ pendingRestore: null })
  const current = () => useApp.getState().queryId === queryId
  try {
    if (r.sel?.all) useApp.setState({ sel: { all: true, ids: new Set(), exclude: new Set(r.sel.exclude), anchor: null } })
    else if (r.sel?.ids.length) {
      const { ids } = await rpc('library.queryPositions', { queryId, ids: r.sel.ids })
      if (current() && ids.length) useApp.setState({ sel: { all: false, ids: new Set(ids), exclude: new Set(), anchor: null } })
    }
    const anchor = r.focusId ?? r.anchorId
    if (anchor === null || !current()) return
    const pos = await rpc('query.positionOf', { queryId, photoId: anchor })
    if (pos < 0 || !current()) return
    tiles.ensure(pos - 100, pos + 200)
    if (r.focusId === null) return scrollToIndex(pos)
    useApp.getState().setFocus(pos, r.focusId)
    useApp.setState((s) => ({ sel: { ...s.sel, anchor: pos } }))
  } catch {
    /* photos gone or core restarting: the plain view is fine */
  }
}

/** Launch: catalog settings (start screen, folder view memory), then the saved session or start screen; then Finder-opened paths. */
function useBoot() {
  useEffect(() => {
    let alive = true
    void (async () => {
      let s: Settings | null = null
      try {
        s = await rpc('settings.getAll', {})
      } catch {
        /* core unavailable: defaults */
      }
      if (!alive) return
      const st = useApp.getState()
      st.setViewMemory(s?.['view.perSource'] ?? {}, s?.['view.folderDefault'] ?? null)
      const plan = startupPlan(s?.['app.startScreen'] ?? 'last', parseSession(localStorage.getItem(SESSION_KEY)))
      if (plan?.kind === 'session') st.restoreSession(plan.snap)
      else if (plan?.kind === 'memories') st.go({ view: 'memories', label: 'For You' }, false)
      st.set('booted', true)
      void openPending()
    })()
    return () => {
      alive = false
    }
  }, [])
}

/** Save the session (debounced) on navigation / selection / focus / scroll changes and when the window closes. */
function useSessionPersistence() {
  useEffect(() => {
    let timer = 0
    const save = () => {
      window.clearTimeout(timer)
      const s = useApp.getState()
      if (!s.booted || s.pendingRestore) return
      const first = s.focusId === null ? firstVisibleIndex() : null
      const anchorId = first !== null ? (tiles.get(first)?.id ?? null) : null
      const snap = serializeSession({
        nav: s.nav,
        layout: s.layout,
        sort: s.sort,
        filters: s.filters,
        search: s.search,
        focusId: s.focusId,
        sel: s.sel,
        anchorId
      })
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(snap))
      } catch {
        /* storage full: keep the previous session */
      }
    }
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(save, 500)
    }
    const off = useApp.subscribe((s, p) => {
      if (
        s.nav !== p.nav ||
        s.layout !== p.layout ||
        s.sort !== p.sort ||
        s.filters !== p.filters ||
        s.search !== p.search ||
        s.focusId !== p.focusId ||
        s.sel !== p.sel
      )
        soon()
    })
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('[data-zone="center"]')) soon()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('beforeunload', save)
    return () => {
      off()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('beforeunload', save)
      window.clearTimeout(timer)
    }
  }, [])
}

/** Keeps the open Core query in sync with navigation, filters, search, sort; reacts to invalidations. */
function useQuerySync() {
  const nav = useApp((s) => s.nav)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const sort = useApp((s) => s.sort)
  const booted = useApp((s) => s.booted)
  const seq = useRef(0)
  const lastSpec = useRef('')

  const open = async (keepFocus: boolean) => {
    const st = useApp.getState()
    const spec = specOf(st)
    const n = ++seq.current
    try {
      const r = await rpc('query.open', { spec })
      if (n !== seq.current) return
      const prevQuery = st.queryId
      tiles.reset(r.queryId)
      useApp.getState().setQuery(r.queryId, r.total, r.label ?? null)
      if (prevQuery && prevQuery !== r.queryId) void rpc('query.close', { queryId: prevQuery }).catch(() => undefined)
      if (keepFocus && st.focusId !== null) {
        const pos = await rpc('query.positionOf', { queryId: r.queryId, photoId: st.focusId })
        if (pos >= 0) useApp.getState().setFocus(pos, st.focusId)
      }
      tiles.ensure(0, 400)
      if (!keepFocus) void applyRestore(r.queryId)
      lastSpec.current = JSON.stringify(spec)
    } catch (e) {
      if (n === seq.current) {
        useApp.getState().setQuery(null, 0)
        useApp.getState().toast(e && typeof e === 'object' && 'message' in e ? String(e.message) : 'Query failed', 'error')
      }
    }
  }

  useEffect(() => {
    if (booted) void open(false)
  }, [nav.source, filters, search, sort, booted]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const reopen = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void open(true), 500)
    }
    const offs = [
      onEvent('query.invalidated', ({ reason }) => {
        const st = useApp.getState()
        const userDependent =
          !!st.filters || !!st.search.trim() || (!STABLE_SOURCES.has(st.nav.source.kind) && !(st.nav.source.kind === 'builtin' && st.nav.source.key === 'all'))
        if (reason === 'edit' && !userDependent) tiles.refreshAll()
        else reopen()
      }),
      onEvent('photo.changed', ({ ids }) => tiles.refreshIds(ids)),
      window.ck.on('core.reconnected', () => void open(true))
    ]
    return () => {
      offs.forEach((o) => o())
      if (timer) clearTimeout(timer)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Move grid focus to index `target` (clamped), selecting it or extending the range selection. */
function focusTo(target: number, extend: boolean) {
  const st = useApp.getState()
  if (!st.total) return
  const i = Math.max(0, Math.min(st.total - 1, target))
  tiles.ensure(i - 50, i + 50)
  const t = tiles.get(i)
  if (!t) return
  if (extend && st.sel.anchor !== null) {
    const a = Math.min(st.sel.anchor, i)
    const b = Math.max(st.sel.anchor, i)
    const ids: number[] = []
    for (let k = a; k <= b; k++) {
      const x = tiles.get(k)
      if (x) ids.push(x.id)
    }
    st.select(t.id, i, 'range', ids)
  } else st.select(t.id, i, 'single')
}

const moveFocus = (delta: number, extend: boolean) => focusTo(useApp.getState().focusIndex + delta, extend)

/** ↑/↓ and PageUp/PageDown: aspect-preserving grid styles provide geometric neighbours; uniform cells step by columns. */
function moveVertical(dir: 1 | -1, page: boolean, extend: boolean, cols: number) {
  const st = useApp.getState()
  const geo = st.layout === 'grid' && st.previewPane !== 'filmstrip' ? (page ? gridMetrics.page : gridMetrics.vertical) : null
  if (geo) return focusTo(geo(st.focusIndex, dir), extend)
  moveFocus(dir * cols * (page ? gridMetrics.rowsVisible : 1), extend)
}

type Zone = 'sidebar' | 'center' | 'inspector'

function zoneOf(el: Element | null): Zone | null {
  if (!el) return null
  if (el.closest('#ck-sidebar')) return 'sidebar'
  if (el.closest('[data-zone="inspector"]')) return 'inspector'
  if (el.closest('[data-zone="center"]')) return 'center'
  return null
}

/** Tab cycles panels only from the sidebar tree, the photo grid/list, a panel root or the page itself. */
function isZoneRoot(t: EventTarget | null): boolean {
  if (!(t instanceof Element) || t === document.body) return true
  return !!t.closest('#ck-sidebar, [role="grid"]') || t.matches('[data-zone]')
}

function focusZone(z: Zone): boolean {
  if (z === 'sidebar') return focusSidebar()
  const root = document.querySelector<HTMLElement>(`[data-zone="${z}"]`)
  if (!root) return false
  const target =
    (z === 'center' ? document.getElementById('ck-grid') : null) ??
    root.querySelector<HTMLElement>('[tabindex="0"], button:not([disabled]), input, select, textarea, [contenteditable]') ??
    root
  target.focus()
  return true
}

/** Tab / Mod+Alt+←/→: cycle keyboard focus between the visible panels (sidebar ↔ center ↔ inspector). */
function cycleZone(dir: 1 | -1): void {
  const st = useApp.getState()
  const zones: Zone[] = [...(st.sidebar ? (['sidebar'] as const) : []), 'center', ...(st.inspector && st.nav.view === 'browse' ? (['inspector'] as const) : [])]
  const cur = zoneOf(document.activeElement) ?? 'center'
  const at = Math.max(0, zones.indexOf(cur))
  for (let k = 1; k <= zones.length; k++) if (focusZone(zones[(at + dir * k + zones.length * k) % zones.length])) return
}

function command(cmd: string) {
  const st = useApp.getState()
  if (runCommand(cmd)) return
  switch (cmd) {
    case 'add-folder':
      return void addFolder()
    case 'settings':
      return st.go({ view: 'settings', label: 'Settings' })
    case 'find':
      return window.dispatchEvent(new Event('ck:focus-search'))
    case 'select-all':
      return st.selectAll()
    case 'select-none':
      return st.selectNone()
    case 'undo':
      return void undoAction()
    case 'redo':
      return void redoAction()
    case 'view-grid':
      return st.setLayout('grid')
    case 'view-list':
      return st.setLayout('list')
    case 'view-timeline':
      return st.setLayout('timeline')
    case 'view-map':
      return st.go({ view: 'map', label: 'Map' })
    case 'toggle-sidebar':
      return st.set('sidebar', !st.sidebar)
    case 'toggle-inspector':
      return st.set('inspector', !st.inspector)
    case 'job-center':
      return st.set('jobCenter', !st.jobCenter)
    case 'shortcuts':
      return st.set('shortcuts', !st.shortcuts)
    case 'view-default-all-folders':
      return st.makeFolderDefault()
    case 'command-palette':
      return st.set('palette', !st.palette)
  }
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      const st = useApp.getState()
      const mod = e.metaKey || e.ctrlKey
      if (st.palette || st.shortcuts || st.goto || st.tour) return
      // Go to (Mod+G is the File menu accelerator; Mod+Shift+O is the alternate binding).
      if (mod && e.shiftKey && !e.altKey && e.code === 'KeyO') return void (e.preventDefault(), st.set('goto', true))
      const overlay = st.viewerOpen || st.quickLook
      if (!overlay) {
        // Panel focus: Mod+Alt+←/→ anywhere; Tab from the sidebar tree or the photo area (forms keep native Tab).
        if (mod && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return void (e.preventDefault(), cycleZone(e.key === 'ArrowRight' ? 1 : -1))
        if (e.key === 'Tab' && !mod && !e.altKey && isZoneRoot(e.target)) return void (e.preventDefault(), cycleZone(e.shiftKey ? -1 : 1))
        // Folder tree navigation from the grid (and the sidebar): Alt+↑/↓ previous/next folder, Alt+← enclosing folder.
        if (e.altKey && (st.nav.view === 'browse' || zoneOf(e.target as Element | null) === 'sidebar')) {
          const dir = e.key === 'ArrowDown' ? 'next' : e.key === 'ArrowUp' ? 'prev' : e.key === 'ArrowLeft' && !mod ? 'parent' : null
          if (dir) return void (e.preventDefault(), stepFolder(dir))
        }
      }
      // Rating/label/flag keys act on photos: only in photo views (grid/list/timeline, viewer, culling, person pages).
      const photoView = st.viewerOpen || ['browse', 'culling', 'person', 'cluster', 'review', 'duplicates'].includes(st.nav.view)
      if (!photoView) return
      if (!mod && !e.altKey) {
        // Stepping through a multi-selection in the viewer / Quick Look: rate the photo on screen, not the whole selection.
        if (overlay && st.focusId !== null && selectionCount(st) >= 2 && cullKeyFor(e, st.focusId)) return void e.preventDefault()
        if (/^[0-5]$/.test(e.key)) return void (setRating(Number(e.key)), e.preventDefault())
        if (e.key === '6' || e.code === 'Digit6') return void setLabel(e.shiftKey ? 'purple' : 'red')
        if (e.key === '7') return void setLabel('yellow')
        if (e.key === '8') return void setLabel('green')
        if (e.key === '9') return void setLabel('blue')
        if (e.key === '^' && e.shiftKey) return void setLabel('purple')
        if (e.key === 'p' || e.key === 'P') return void setFlag('pick')
        if (e.key === 'x' || e.key === 'X') return void setFlag('reject')
        if (e.key === 'u' || e.key === 'U') return void setFlag(null)
        if (e.key === '.') return void toggleFavorite()
        if (e.key === '?') return command('shortcuts')
      }
      if (st.viewerOpen) return
      if (st.nav.view !== 'browse') return
      if (st.quickLook && !mod && !e.altKey) {
        if (e.key === ' ' || e.key === 'Escape') return void (e.preventDefault(), st.set('quickLook', false))
        if (e.key === 'Enter') {
          e.preventDefault()
          st.set('quickLook', false)
          return st.set('viewerOpen', true)
        }
        if (stepsSelection(selectionCount(st), st.stepAll) && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
          e.preventDefault()
          return stepFocus(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1)
        }
      }
      const cols = st.layout === 'list' ? 1 : gridMetrics.cols
      if (mod && (e.key === 'Backspace' || e.key === 'Delete')) return void (e.preventDefault(), trashSelection())
      if (e.key === 'Delete') return void (e.preventDefault(), trashSelection())
      if (mod && e.key === 'r') return void (e.preventDefault(), revealFocused())
      if (mod && e.key === 'f') return void (e.preventDefault(), st.set('filterBar', !st.filterBar))
      if (mod && e.key === '[') return st.goBack()
      if (mod && e.key === ']') return st.goForward()
      if (mod || e.altKey) return
      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault()
          return moveFocus(1, e.shiftKey)
        case 'ArrowLeft':
          e.preventDefault()
          return moveFocus(-1, e.shiftKey)
        case 'ArrowDown':
          e.preventDefault()
          return moveVertical(1, false, e.shiftKey, cols)
        case 'ArrowUp':
          e.preventDefault()
          return moveVertical(-1, false, e.shiftKey, cols)
        case 'PageDown':
          e.preventDefault()
          return moveVertical(1, true, e.shiftKey, cols)
        case 'PageUp':
          e.preventDefault()
          return moveVertical(-1, true, e.shiftKey, cols)
        case 'Home':
          return moveFocus(-1e9, e.shiftKey)
        case 'End':
          return moveFocus(1e9, e.shiftKey)
        case 'Enter':
          e.preventDefault()
          if (st.focusId === null) moveFocus(0, false)
          return st.set('viewerOpen', true)
        case ' ':
          e.preventDefault()
          if (!st.total) return
          if (st.focusId === null) moveFocus(0, false)
          return st.set('quickLook', true)
        case 'h':
        case 'H':
          return setHidden(!(st.nav.source.kind === 'builtin' && st.nav.source.key === 'hidden'))
        case 'J':
          return cycleTileStyle()
        case 'Escape':
          return st.selectNone()
      }
    }
    window.addEventListener('keydown', onKey)
    // Commands chosen in the command palette arrive as DOM events.
    const onPaletteCommand = (e: Event) => command((e as CustomEvent<string>).detail)
    window.addEventListener(COMMAND_EVENT, onPaletteCommand)
    const offCmd = window.ck.onCommand(command)
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) useApp.getState().goBack()
      if (e.button === 4) useApp.getState().goForward()
    }
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(COMMAND_EVENT, onPaletteCommand)
      window.removeEventListener('mouseup', onMouse)
      offCmd()
    }
  }, [])
}

function Center() {
  const view = useApp((s) => s.nav.view)
  const layout = useApp((s) => s.layout)
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const filterBar = useApp((s) => s.filterBar)
  if (view !== 'browse') {
    const V = viewFor(view)
    // Registered feature components are module-level and stable; this is a lookup, not a component definition.
    // oxlint-disable-next-line react/static-components
    return V ? <V /> : <Empty title="Not available">This view is not available.</Empty>
  }
  const Layout = layout === 'grid' ? null : viewFor(layout)
  return (
    <div className="flex h-full flex-col">
      {filterBar && <FilterBar />}
      <SemanticResultsHeader />
      <div className="min-h-0 flex-1">
        {/* oxlint-disable-next-line react/static-components -- registry lookup, stable identity */}
        {queryId && total === 0 ? <EmptyLibrary /> : <PreviewLayout>{Layout ? <Layout /> : <Grid />}</PreviewLayout>}
      </div>
    </div>
  )
}

function EmptyLibrary() {
  const search = useApp((s) => s.search)
  const filters = useApp((s) => s.filters)
  const nav = useApp((s) => s.nav)
  if (search || filters) return <Empty title="No matches">Try a different search or clear the filters.</Empty>
  if (nav.source.kind === 'builtin' && nav.source.key === 'all')
    return (
      <Empty
        title="Your library is empty"
        action={
          <Button variant="primary" onClick={() => void addFolder()}>
            Add a folder…
          </Button>
        }
      >
        Photos stay where they are. CK Viewer catalogs them in place, entirely on this Mac.
      </Empty>
    )
  return <Empty title="Nothing here yet" />
}

export function App() {
  useBoot()
  useQuerySync()
  useSessionPersistence()
  useKeyboard()
  const sidebar = useApp((s) => s.sidebar)
  const inspector = useApp((s) => s.inspector)
  const viewerOpen = useApp((s) => s.viewerOpen)
  const quickLook = useApp((s) => s.quickLook)
  const goto = useApp((s) => s.goto)
  const view = useApp((s) => s.nav.view)

  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return
    e.preventDefault()
    for (const f of Array.from(e.dataTransfer.files)) {
      const path = window.ck.pathForFile(f)
      if (path) void addDroppedFolder(path)
    }
  }

  return (
    <div className="flex h-full flex-col" onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <div className="w-[230px] shrink-0 border-r border-line bg-panel">
            <Sidebar />
          </div>
        )}
        <main className="min-w-0 flex-1 bg-bg" data-zone="center" tabIndex={-1}>
          <Center />
        </main>
        {inspector && view === 'browse' && (
          <div className="w-[300px] shrink-0 border-l border-line bg-panel" data-zone="inspector" tabIndex={-1}>
            <Inspector />
          </div>
        )}
      </div>
      <StatusBar />
      {quickLook && view === 'browse' && !viewerOpen && <QuickLook />}
      {viewerOpen && <Viewer />}
      {goto && <GotoBar />}
      <Toasts />
      <FirstRun />
      <TourHost />
    </div>
  )
}
