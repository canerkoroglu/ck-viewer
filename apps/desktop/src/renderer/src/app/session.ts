import { useEffect } from 'react'
import type { Settings } from '@shared/contract'
import { t } from '@shared/i18n'
import { rpc } from '../lib/rpc'
import { reportError } from '../lib/report'
import { tiles } from '../lib/tiles'
import { useApp } from '../stores/app'
import { parseSession, serializeSession, SESSION_KEY, startupPlan, type StartScreen } from '../stores/session'
import { openPending } from '../features/finder'
import { RELOAD_RESTORE_KEY } from '../components/ErrorBoundary'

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
export async function applyRestore(queryId: string): Promise<void> {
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

/** A window reload from the crash fallback overrides the start screen once ("Reload window" → session, "Start from All Photos" → browse). */
function takeReloadStart(): StartScreen | null {
  try {
    const v = sessionStorage.getItem(RELOAD_RESTORE_KEY)
    sessionStorage.removeItem(RELOAD_RESTORE_KEY)
    return v === 'last' || v === 'browse' ? v : null
  } catch {
    /* storage unavailable: normal launch */
    return null
  }
}

/** Launch: catalog settings (start screen, folder view memory), then the saved session or start screen; then Finder-opened paths. */
export function useBoot() {
  useEffect(() => {
    let alive = true
    void (async () => {
      let s: Settings | null = null
      try {
        s = await rpc('settings.getAll', {})
      } catch (e) {
        // Core unavailable: launch with defaults.
        reportError('boot.settings', e)
      }
      if (!alive) return
      const st = useApp.getState()
      st.setViewMemory(s?.['view.perSource'] ?? {}, s?.['view.folderDefault'] ?? null)
      const start = takeReloadStart() ?? s?.['app.startScreen'] ?? 'last'
      const plan = startupPlan(start, parseSession(localStorage.getItem(SESSION_KEY)))
      if (plan?.kind === 'session') st.restoreSession(plan.snap)
      else if (plan?.kind === 'memories') st.go({ view: 'memories', label: t('shell.nav.forYou') }, false)
      st.set('booted', true)
      void openPending()
    })()
    return () => {
      alive = false
    }
  }, [])
}

/** Save the session (debounced) on navigation / selection / focus / scroll changes and when the window closes. */
export function useSessionPersistence() {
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
