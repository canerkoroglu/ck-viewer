import { useEffect, useState } from 'react'
import type { CustomLabelDTO } from '@shared/contract/metadata'
import type { OwnedField, OwnedValue } from '@shared/xmp-owned'
import type { ColorLabel } from '@shared/types'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { selectionDto } from '../../stores/app'
import { attempt, promptText, run } from '../organize/data'

/** Shared data and actions of the metadata feature: custom labels (RATE-05), conflicts (META-02/06), revert (META-05). */

let cache: CustomLabelDTO[] = []
const subs = new Set<(l: CustomLabelDTO[]) => void>()
let wired = false

function reload(): void {
  void rpc('labels.list', {})
    .then((l) => {
      cache = l
      for (const s of subs) s(l)
    })
    .catch(logged('metadata.labels'))
}

/** Custom labels, kept current by `labels.changed`. */
export function useCustomLabels(): CustomLabelDTO[] {
  const [labels, setLabels] = useState(cache)
  useEffect(() => {
    if (!wired) {
      wired = true
      onEvent('labels.changed', reload)
    }
    subs.add(setLabels)
    reload()
    return () => void subs.delete(setLabels)
  }, [])
  return labels
}

export const FIELD_LABEL: Record<OwnedField, string> = {
  rating: 'Rating',
  label: 'Color label',
  title: 'Title',
  caption: 'Caption',
  creator: 'Creator',
  copyright: 'Copyright',
  keywords: 'Keywords'
}

/** Display text of a normalised owned value (rating codes like '3:pick', label keys, keyword paths). */
export function fmtOwned(field: OwnedField, v: OwnedValue, names: Record<ColorLabel, string> | null): string {
  if (v === null || (Array.isArray(v) && !v.length)) return '—'
  if (Array.isArray(v)) return v.map((p) => p.split('|').join(' › ')).join(', ')
  if (field === 'rating') {
    if (v === 'reject') return 'Rejected'
    const [stars, flag] = v.split(':')
    return `${Number(stars) ? '★'.repeat(Number(stars)) : 'No stars'}${flag === 'pick' ? ' · Picked' : ''}`
  }
  if (field === 'label') return names?.[v as ColorLabel] ?? v
  return v
}

export async function setCustomLabel(id: number, on: boolean): Promise<void> {
  const sel = selectionDto()
  if (sel) await run(() => rpc('labels.assign', { sel, id, on }))
}

/** Prompt for a name, create the label, and (optionally) put it on the selection. */
export async function newCustomLabel(assign: boolean): Promise<void> {
  const name = (await promptText({ title: 'New Label', label: 'Name', placeholder: 'e.g. Client A', okLabel: 'Create' }))?.trim()
  if (!name) return
  const l = await attempt(() => rpc('labels.create', { name }))
  if (l && assign) await setCustomLabel(l.id, true)
}

export async function renameLabel(l: CustomLabelDTO): Promise<void> {
  const name = (await promptText({ title: 'Rename Label', label: 'Name', initial: l.name, okLabel: 'Rename' }))?.trim()
  if (name && name !== l.name) await attempt(() => rpc('labels.rename', { id: l.id, name }))
}

export async function deleteLabel(l: CustomLabelDTO): Promise<void> {
  const choice = await native('dialog.confirm', {
    message: `Delete the label “${l.name}”?`,
    detail: `${l.count ? `It is removed from ${l.count} photo${l.count === 1 ? '' : 's'}. ` : ''}Labels live only in the catalog; no file is changed.`,
    buttons: ['Delete', 'Cancel'],
    destructive: true
  })
  if (choice === 0) await attempt(() => rpc('labels.delete', { id: l.id }))
}

/** Context menu of a label row (sidebar, settings). */
export async function labelMenu(l: CustomLabelDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'assign', label: `Add “${l.name}” to Selection` },
      { id: 'unassign', label: `Remove “${l.name}” from Selection` },
      { type: 'separator' },
      { id: 'rename', label: 'Rename…' },
      { id: 'delete', label: 'Delete…' }
    ]
  })
  if (r === 'assign' || r === 'unassign') await setCustomLabel(l.id, r === 'assign')
  else if (r === 'rename') await renameLabel(l)
  else if (r === 'delete') await deleteLabel(l)
}

export async function revertSelection(): Promise<void> {
  const sel = selectionDto()
  if (sel) await run(() => rpc('xmp.revert', { sel }))
}

export async function resolveConflicts(action: 'keep' | 'file' | 'merge', field?: OwnedField): Promise<void> {
  const sel = selectionDto()
  if (sel) await run(() => rpc('xmp.resolve', { sel, action, field }))
}
