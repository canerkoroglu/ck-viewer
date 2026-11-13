import type { ColorLabel, Flag } from '@shared/types'
import type { MutationResult } from '@shared/contract'
import { native, rpc, errMessage } from './rpc'
import { selectionDto, useApp } from '../stores/app'

/** User actions shared by keyboard shortcuts, inspector, menus, and the viewer. */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info', undoable = false) =>
  useApp.getState().toast(m, kind, undoable ? { label: 'Undo', run: () => void undoAction() } : undefined)

async function mutate(fn: () => Promise<MutationResult>, quiet = false): Promise<void> {
  try {
    const r = await fn()
    if (!quiet || r.count > 1) toast(r.label, 'success', r.undoable)
  } catch (e) {
    toast(errMessage(e), 'error')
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

export async function undoAction(): Promise<void> {
  const r = await rpc('edit.undo', {})
  toast(r ? `Undid: ${r.label}` : 'Nothing to undo')
}
export async function redoAction(): Promise<void> {
  const r = await rpc('edit.redo', {})
  toast(r ? `Redid: ${r.label}` : 'Nothing to redo')
}

export async function addFolder(): Promise<void> {
  const t = await native('dialog.addFolder', {})
  if (!t) return
  try {
    const root = await rpc('library.addRoot', { pathToken: t.token })
    toast(`Added “${root.name}”. Scanning in the background…`, 'success')
    await rpc('settings.set', { key: 'app.firstRunDone', value: true })
  } catch (e) {
    toast(errMessage(e), 'error')
  }
}

export async function addDroppedFolder(path: string): Promise<void> {
  const t = await native('drop.token', { path })
  if (!t?.isDir) return toast('Drop a folder to add it to your library')
  try {
    const root = await rpc('library.addRoot', { pathToken: t.token })
    toast(`Added “${root.name}”`, 'success')
  } catch (e) {
    toast(errMessage(e), 'error')
  }
}

export async function selectedIds(limit = 100000): Promise<number[]> {
  const s = sel()
  if (!s) return []
  return rpc('photo.resolve', { sel: s, limit })
}

export async function trashSelection(): Promise<void> {
  const ids = await selectedIds()
  if (!ids.length) return
  const r = await native('shell.trash', { ids })
  if (r) toast(`Moved ${r.trashed} to Trash${r.failed ? ` (${r.failed} failed)` : ''}`, r.failed ? 'error' : 'success')
}

export async function revealFocused(): Promise<void> {
  const id = useApp.getState().focusId
  if (id !== null) await native('shell.reveal', { id })
}
