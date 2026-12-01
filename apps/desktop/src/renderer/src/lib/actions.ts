import type { ColorLabel, Flag } from '@shared/types'
import type { MutationResult } from '@shared/contract'
import { t } from '@shared/i18n'
import { native, rpc } from './rpc'
import { toastError } from './report'
import { selectionDto, useApp } from '../stores/app'

/** User actions shared by keyboard shortcuts, inspector, menus, and the viewer. */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info', undoable = false) =>
  useApp.getState().toast(m, kind, undoable ? { label: t('common.undo'), run: () => void undoAction() } : undefined)

async function mutate(fn: () => Promise<MutationResult>, quiet = false): Promise<void> {
  try {
    const r = await fn()
    if (!quiet || r.count > 1) toast(r.label, 'success', r.undoable)
  } catch (e) {
    toastError(e, 'mutate')
  }
}

function sel() {
  return selectionDto()
}

export const setRating = (rating: number) => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.setRating', { sel: s, rating }), true)
}
export const setLabel = (label: ColorLabel | null) => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.setLabel', { sel: s, label }), true)
}
export const setFlag = (flag: Flag | null) => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.setFlag', { sel: s, flag }), true)
}
export const toggleFavorite = () => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.toggleFavorite', { sel: s }), true)
}
export const setHidden = (hidden: boolean) => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.setHidden', { sel: s, hidden }))
}

/** Photo › Rotate (catalog-only, undoable): 90 = right, -90 = left; stills only. */
export const rotateSelection = (by: 90 | -90 | 180) => {
  const s = sel()
  if (s) void mutate(() => rpc('photo.rotate', { sel: s, by }))
}

/** Rotate one photo (the viewer's R / Shift+R), whatever the selection. */
export const rotatePhoto = (id: number, by: 90 | -90) => void mutate(() => rpc('photo.rotate', { sel: { include: [id] }, by }), true)

export async function undoAction(): Promise<void> {
  try {
    const r = await rpc('edit.undo', {})
    toast(r ? t('shell.actions.undid', { label: r.label }) : t('shell.actions.nothingToUndo'))
  } catch (e) {
    toastError(e, 'edit.undo')
  }
}
export async function redoAction(): Promise<void> {
  try {
    const r = await rpc('edit.redo', {})
    toast(r ? t('shell.actions.redid', { label: r.label }) : t('shell.actions.nothingToRedo'))
  } catch (e) {
    toastError(e, 'edit.redo')
  }
}

export async function addFolder(): Promise<void> {
  const tok = await native('dialog.addFolder', {})
  if (!tok) return
  try {
    const root = await rpc('library.addRoot', { pathToken: tok.token })
    toast(t('shell.actions.addedScanning', { name: root.name }), 'success')
    await rpc('settings.set', { key: 'app.firstRunDone', value: true })
  } catch (e) {
    toastError(e, 'library.addRoot')
  }
}

export async function addDroppedFolder(path: string): Promise<void> {
  const tok = await native('drop.token', { path })
  if (!tok?.isDir) return toast(t('shell.actions.dropFolder'))
  try {
    const root = await rpc('library.addRoot', { pathToken: tok.token })
    toast(t('shell.actions.added', { name: root.name }), 'success')
  } catch (e) {
    toastError(e, 'library.addRoot')
  }
}

export async function selectedIds(limit = 100000): Promise<number[]> {
  const s = sel()
  if (!s) return []
  return rpc('photo.resolve', { sel: s, limit })
}

export async function trashSelection(): Promise<void> {
  try {
    const ids = await selectedIds()
    if (!ids.length) return
    const r = await native('shell.trash', { ids })
    if (r)
      toast(
        r.failed ? t('shell.actions.trashedFailed', { count: r.trashed, failed: r.failed }) : t('shell.actions.trashed', { count: r.trashed }),
        r.failed ? 'error' : 'success'
      )
  } catch (e) {
    toastError(e, 'shell.trash')
  }
}

export async function revealFocused(): Promise<void> {
  const id = useApp.getState().focusId
  if (id !== null) await native('shell.reveal', { id }).catch((e: unknown) => toastError(e, 'shell.reveal'))
}
