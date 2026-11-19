import { t, type MessageKey } from '@shared/i18n'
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

export const FIELD_LABEL: Record<OwnedField, MessageKey> = {
  rating: 'metadata.field.rating',
  label: 'metadata.field.label',
  title: 'metadata.field.title',
  caption: 'metadata.field.caption',
  creator: 'metadata.field.creator',
  copyright: 'metadata.field.copyright',
  keywords: 'metadata.field.keywords',
  event_name: 'metadata.field.eventName',
  event_cast: 'metadata.field.eventCast',
  event_venue: 'metadata.field.eventVenue',
  event_city: 'metadata.field.eventCity',
  event_country: 'metadata.field.eventCountry'
}

/** Display text of a normalised owned value (rating codes like '3:pick', label keys, keyword paths). */
export function fmtOwned(field: OwnedField, v: OwnedValue, names: Record<ColorLabel, string> | null): string {
  if (v === null || (Array.isArray(v) && !v.length)) return '—'
  if (Array.isArray(v)) return v.map((p) => p.split('|').join(' › ')).join(', ')
  if (field === 'rating') {
    if (v === 'reject') return t('metadata.owned.rejected')
    const [stars, flag] = v.split(':')
    const rating = Number(stars) ? '★'.repeat(Number(stars)) : t('metadata.owned.noStars')
    return flag === 'pick' ? t('metadata.owned.picked', { rating }) : rating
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
  const name = (
    await promptText({
      title: t('metadata.prompt.newTitle'),
      label: t('metadata.prompt.name'),
      placeholder: t('metadata.prompt.placeholder'),
      okLabel: t('metadata.prompt.create')
    })
  )?.trim()
  if (!name) return
  const l = await attempt(() => rpc('labels.create', { name }))
  if (l && assign) await setCustomLabel(l.id, true)
}

export async function renameLabel(l: CustomLabelDTO): Promise<void> {
  const name = (
    await promptText({ title: t('metadata.prompt.renameTitle'), label: t('metadata.prompt.name'), initial: l.name, okLabel: t('common.rename') })
  )?.trim()
  if (name && name !== l.name) await attempt(() => rpc('labels.rename', { id: l.id, name }))
}

export async function deleteLabel(l: CustomLabelDTO): Promise<void> {
  const choice = await native('dialog.confirm', {
    message: t('metadata.deleteConfirm', { name: l.name }),
    detail: t('metadata.deleteDetail', { count: l.count }),
    buttons: [t('common.delete'), t('common.cancel')],
    destructive: true
  })
  if (choice === 0) await attempt(() => rpc('labels.delete', { id: l.id }))
}

/** Context menu of a label row (sidebar, settings). */
export async function labelMenu(l: CustomLabelDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'assign', label: t('metadata.menu.addNamed', { name: l.name }) },
      { id: 'unassign', label: t('metadata.menu.removeNamed', { name: l.name }) },
      { type: 'separator' },
      { id: 'rename', label: t('metadata.menu.rename') },
      { id: 'delete', label: t('metadata.menu.delete') }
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
