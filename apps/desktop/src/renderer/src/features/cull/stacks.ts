import type { StackKind, TileDTO } from '@shared/types'
import { t, type MessageKey } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { tiles } from '../../lib/tiles'
import { selectionCount, selectionDto, useApp } from '../../stores/app'
import { undoAction } from '../../lib/actions'
import { setSetting } from '../settings/useSettings'

/**
 * Stack actions for the grid, menus and keys. Inline expansion re-collapses the open Core query in place (same
 * query id, new total), so the grid keeps its scroll position; in uncollapsed queries the stack opens as its own
 * source instead.
 */

const STACK_LABEL: Record<StackKind, MessageKey> = { raw_jpeg: 'stacks.kind.raw_jpeg', burst: 'stacks.kind.burst', manual: 'stacks.kind.manual' }

export const stackLabel = (kind: StackKind): string => t(STACK_LABEL[kind])

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info', undoable = false) =>
  useApp.getState().toast(m, kind, undoable ? { label: t('common.undo'), run: () => void undoAction() } : undefined)

/** Re-read the open query after Core re-collapsed it; keeps focus on `focusId`. */
async function refreshQuery(queryId: string, total: number, focusId: number | null): Promise<void> {
  const st = useApp.getState()
  if (st.queryId !== queryId) return
  tiles.reset(queryId)
  // Expanding/collapsing changes tiles only; the matching photo count stays.
  st.setQuery(queryId, total, st.photos, st.queryLabel)
  if (focusId !== null) {
    const pos = await rpc('query.positionOf', { queryId, photoId: focusId })
    if (pos >= 0 && useApp.getState().queryId === queryId) useApp.getState().setFocus(pos, focusId)
  }
  tiles.ensure(0, 400)
}

export function openStack(stackId: number, kind?: StackKind): void {
  useApp.getState().go({ view: 'browse', source: { kind: 'stack', id: stackId }, label: kind ? stackLabel(kind) : t('stacks.kind.manual') })
}

/** Expand / collapse the stack of a tile inline (or open it when the query isn't collapsed). */
export async function toggleStack(tile: TileDTO): Promise<void> {
  const queryId = useApp.getState().queryId
  if (!queryId || tile.stackId === undefined) return
  try {
    const r = await rpc('stacks.setExpanded', { queryId, stackIds: [tile.stackId], expanded: !tile.stackOpen })
    if (!r.collapsed) return openStack(tile.stackId, tile.stackKind)
    if (r.total !== null) await refreshQuery(queryId, r.total, tile.id)
  } catch (e) {
    toastError(e, 'stacks.toggle')
  }
}

export async function setAllExpanded(expanded: boolean): Promise<void> {
  const st = useApp.getState()
  if (!st.queryId) return
  try {
    const r = await rpc('stacks.setExpanded', { queryId: st.queryId, all: true, expanded })
    if (r.total !== null) await refreshQuery(st.queryId, r.total, st.focusId)
  } catch (e) {
    toastError(e, 'stacks.expandAll')
  }
}

export const setCollapseStacks = (on: boolean) => setSetting('grid.collapseStacks', on)

async function mutate(fn: () => Promise<{ label: string; count: number; undoable: boolean }>): Promise<void> {
  try {
    const r = await fn()
    toast(r.label, r.count ? 'success' : 'info', r.undoable)
  } catch (e) {
    toastError(e, 'stacks.mutate')
  }
}

export function stackSelection(): void {
  const st = useApp.getState()
  const sel = selectionDto(st)
  if (!sel || selectionCount(st) < 2) return toast(t('stacks.selectTwo'))
  void mutate(() => rpc('stacks.create', { sel, coverId: st.focusId ?? undefined }))
}

export function unstackSelection(): void {
  const sel = selectionDto()
  if (sel) void mutate(() => rpc('stacks.unstack', { sel }))
}

export function removeSelectionFromStack(): void {
  const sel = selectionDto()
  if (sel) void mutate(() => rpc('stacks.remove', { sel }))
}

export function setFocusedAsCover(): void {
  const id = useApp.getState().focusId
  if (id !== null) void mutate(() => rpc('stacks.setCover', { photoId: id }))
}

/**
 * "Pick Best Shots": counts first (covers that change, hand-set covers kept, frames "Reject Others" would reject),
 * then the chosen variant as one undoable step. `all` = every burst in the library, else the selection's bursts.
 */
export async function pickBestShots(scope: 'selection' | 'all'): Promise<void> {
  const picked = scope === 'all' ? undefined : selectionDto()
  if (picked === null) return
  const sel = picked
  try {
    const p = await rpc('stacks.bestPreview', { sel })
    if (!p.bursts) return toast(p.unscored ? t('stacks.pick.unscored') : t('stacks.pick.noneInSelection'))
    const detail = [
      t('stacks.pick.covers', { count: p.covers }),
      p.skippedManual ? t('stacks.pick.skipped', { count: p.skippedManual }) : '',
      p.unscored ? t('stacks.pick.unscoredDetail', { count: p.unscored }) : '',
      p.rejects ? t('stacks.pick.rejects', { count: p.rejects }) : ''
    ]
      .filter(Boolean)
      .join('\n')
    const buttons = [t('stacks.pick.setCovers'), ...(p.rejects ? [t('stacks.pick.rejectOthers')] : []), t('common.cancel')]
    const choice = await native('dialog.confirm', { message: t('stacks.pick.confirm', { count: p.bursts }), detail, buttons })
    if (choice === buttons.length - 1 || choice < 0) return
    await mutate(() => rpc('stacks.pickBest', { sel, reject: choice === 1 && p.rejects > 0 }))
  } catch (e) {
    toastError(e, 'stacks.pickBest')
  }
}

/** Tile under the keyboard focus. */
export function focusedTile(): TileDTO | undefined {
  const st = useApp.getState()
  return st.focusId === null ? undefined : tiles.get(st.focusIndex)
}

/** `G`: expand/collapse the focused tile's stack (a member of an expanded stack collapses it onto its head). */
export function toggleFocusedStack(): void {
  const tile = focusedTile()
  if (tile?.stackId === undefined) return
  if (tile.stackHead || tile.stackOpen) void toggleStack(tile)
}
