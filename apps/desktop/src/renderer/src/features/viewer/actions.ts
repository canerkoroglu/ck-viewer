import type { ColorLabel, Flag } from '@shared/types'
import type { MutationResult } from '@shared/contract'
import { errMessage, native, rpc } from '../../lib/rpc'
import { tiles } from '../../lib/tiles'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { useUx } from './store'

/** Commands for slideshow / compare and per-photo rating used by overlays that don't follow the app selection. */

/** Window full screen (viewer button, palette, F11). The View menu's role already binds ⌃⌘F / F11. */
export const toggleFullscreen = (): void => void native('window.fullscreen', {}).catch(() => undefined)

export const isTypingTarget = (t: EventTarget | null): boolean => !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')

/** Explicit selection ids (not `all`), in selection order. */
function explicitSelection(): number[] {
  const st = useApp.getState()
  return st.sel.all ? [] : [...st.sel.ids]
}

export async function startSlideshow(): Promise<void> {
  const st = useApp.getState()
  if (useUx.getState().slideshow) return
  try {
    const picked = explicitSelection()
    let ids: number[]
    let start = 0
    if (picked.length >= 2) ids = picked
    else if (st.sel.all && st.queryId)
      ids = await rpc('photo.resolve', { sel: { queryId: st.queryId, all: true, include: [], exclude: [...st.sel.exclude] }, limit: 500000 })
    else if (st.queryId) {
      ids = await rpc('query.ids', { queryId: st.queryId })
      if (st.focusId !== null) start = Math.max(0, st.focusIndex < ids.length && ids[st.focusIndex] === st.focusId ? st.focusIndex : ids.indexOf(st.focusId))
    } else ids = []
    if (!ids.length) return st.toast('Nothing to show in a slideshow')
    useUx.getState().set('slideshow', { ids, start })
  } catch (e) {
    st.toast(errMessage(e), 'error')
  }
}

export async function openCompare(): Promise<void> {
  const st = useApp.getState()
  let ids = explicitSelection()
  if (st.sel.all && st.queryId)
    ids = await rpc('photo.resolve', { sel: { queryId: st.queryId, all: true, include: [], exclude: [...st.sel.exclude] }, limit: 5 })
  if (ids.length < 2 || ids.length > 4) return st.toast('Select 2–4 photos to compare')
  // Order panes as they appear in the current view.
  const pos = (id: number) => tiles.indexOf(id) ?? Number.MAX_SAFE_INTEGER
  useUx.getState().set(
    'compare',
    [...ids].sort((a, b) => pos(a) - pos(b))
  )
}

/** Move app focus to a photo if it is part of the open query (after slideshow/compare). */
export async function focusPhoto(id: number): Promise<void> {
  const st = useApp.getState()
  if (!st.queryId) return
  const known = tiles.indexOf(id)
  const index = known ?? (await rpc('query.positionOf', { queryId: st.queryId, photoId: id }).catch(() => -1))
  if (index < 0) return
  tiles.ensure(index - 20, index + 20)
  useApp.getState().select(id, index, 'single')
}

async function mutateOne(fn: () => Promise<MutationResult>): Promise<void> {
  try {
    const r = await fn()
    if (r.undoable && r.count > 1) useApp.getState().toast(r.label, 'success', { label: 'Undo', run: () => void undoAction() })
  } catch (e) {
    useApp.getState().toast(errMessage(e), 'error')
  }
}

const KEY_LABELS: Record<string, ColorLabel> = { '6': 'red', '7': 'yellow', '8': 'green', '9': 'blue' }

/**
 * Rating/label/flag keys (UI_UX §7) applied to one photo. Returns true when the key was a culling key.
 * Used by compare (rating keys apply to the focused pane, UI_UX §4.5).
 */
export function cullKeyFor(e: KeyboardEvent, id: number): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false
  const sel = { include: [id] }
  const k = e.key
  if (/^[0-5]$/.test(k) && !e.shiftKey) return (void mutateOne(() => rpc('photo.setRating', { sel, rating: Number(k) })), true)
  if (e.code === 'Digit6' && e.shiftKey) return (void mutateOne(() => rpc('photo.setLabel', { sel, label: 'purple' })), true)
  if (KEY_LABELS[k]) return (void mutateOne(() => rpc('photo.setLabel', { sel, label: KEY_LABELS[k] })), true)
  const flags: Record<string, Flag | null> = { p: 'pick', x: 'reject', u: null }
  const f = k.toLowerCase()
  if (f in flags) return (void mutateOne(() => rpc('photo.setFlag', { sel, flag: flags[f] })), true)
  if (k === '.') return (void mutateOne(() => rpc('photo.toggleFavorite', { sel })), true)
  return false
}
