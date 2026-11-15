import { useEffect } from 'react'
import { revealFocused, setFlag, setHidden, setLabel, setRating, toggleFavorite, trashSelection } from '../lib/actions'
import { isTypingTarget } from '../lib/dom'
import { tiles } from '../lib/tiles'
import { selectionCount, useApp } from '../stores/app'
import { gridMetrics } from '../components/Grid'
import { COMMAND_EVENT } from '../features/viewer/Palette'
import { cullKeyFor } from '../features/viewer/actions'
import { cycleTileStyle } from '../features/viewer'
import { stepFocus } from '../features/viewer/steps'
import { stepFolder } from '../features/goto/actions'
import { stepsSelection } from '../features/goto/logic'
import { command } from './commands'
import { cycleZone, isZoneRoot, zoneOf } from './zones'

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

function onKey(e: KeyboardEvent) {
  if (isTypingTarget(e.target)) return
  const st = useApp.getState()
  const mod = e.metaKey || e.ctrlKey
  if (st.palette || st.shortcuts || st.goto || st.tour) return
  // Go to (Mod+G is the File menu accelerator; Mod+Shift+O is the alternate binding).
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyO') {
    e.preventDefault()
    return st.set('goto', true)
  }
  const overlay = st.viewerOpen || st.quickLook
  if (!overlay) {
    // Panel focus: Mod+Alt+←/→ anywhere; Tab from the sidebar tree or the photo area (forms keep native Tab).
    if (mod && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      return cycleZone(e.key === 'ArrowRight' ? 1 : -1)
    }
    if (e.key === 'Tab' && !mod && !e.altKey && isZoneRoot(e.target)) {
      e.preventDefault()
      return cycleZone(e.shiftKey ? -1 : 1)
    }
    // Folder tree navigation from the grid (and the sidebar): Alt+↑/↓ previous/next folder, Alt+← enclosing folder.
    if (e.altKey && (st.nav.view === 'browse' || zoneOf(e.target instanceof Element ? e.target : null) === 'sidebar')) {
      const dir = e.key === 'ArrowDown' ? 'next' : e.key === 'ArrowUp' ? 'prev' : e.key === 'ArrowLeft' && !mod ? 'parent' : null
      if (dir) {
        e.preventDefault()
        return stepFolder(dir)
      }
    }
  }
  // Rating/label/flag keys act on photos: only in photo views (grid/list/timeline, viewer, culling, person pages).
  const photoView = st.viewerOpen || ['browse', 'culling', 'person', 'cluster', 'review', 'duplicates'].includes(st.nav.view)
  if (!photoView) return
  if (!mod && !e.altKey) {
    // Stepping through a multi-selection in the viewer / Quick Look: rate the photo on screen, not the whole selection.
    if (overlay && st.focusId !== null && selectionCount(st) >= 2 && cullKeyFor(e, st.focusId)) return void e.preventDefault()
    if (/^[0-5]$/.test(e.key)) {
      setRating(Number(e.key))
      return void e.preventDefault()
    }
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
    if (e.key === ' ' || e.key === 'Escape') {
      e.preventDefault()
      return st.set('quickLook', false)
    }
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
  if ((mod && e.key === 'Backspace') || e.key === 'Delete') {
    e.preventDefault()
    return void trashSelection()
  }
  if (mod && e.key === 'r') {
    e.preventDefault()
    return void revealFocused()
  }
  if (mod && e.key === 'f') {
    e.preventDefault()
    return st.set('filterBar', !st.filterBar)
  }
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

/** Commands chosen in the command palette arrive as DOM events. */
function onPaletteCommand(e: Event) {
  if (e instanceof CustomEvent && typeof e.detail === 'string') command(e.detail)
}

/** Mouse back / forward buttons step through navigation history. */
function onMouse(e: MouseEvent) {
  if (e.button === 3) useApp.getState().goBack()
  if (e.button === 4) useApp.getState().goForward()
}

/** Window-level shortcuts, palette / menu commands and mouse history buttons. */
export function useKeyboard() {
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    window.addEventListener(COMMAND_EVENT, onPaletteCommand)
    window.addEventListener('mouseup', onMouse)
    const offCmd = window.ck.onCommand(command)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(COMMAND_EVENT, onPaletteCommand)
      window.removeEventListener('mouseup', onMouse)
      offCmd()
    }
  }, [])
}
