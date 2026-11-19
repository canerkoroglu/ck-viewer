import { useCallback, useEffect, useState } from 'react'
import type { ShowGroupDTO } from '@shared/contract/shows'
import type { EventDetails } from '@shared/event-details'
import { getLocale, t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'
import { run } from '../organize/data'

/** Shared data and actions of the Shows feature: sidebar groups, autocomplete, copy / paste of event details. */

export function useShows(limit: number): { items: ShowGroupDTO[]; total: number } | null {
  const [data, setData] = useState<{ items: ShowGroupDTO[]; total: number } | null>(null)
  const reload = useCallback(() => void rpc('shows.list', { limit }).then(setData).catch(logged('shows.list')), [limit])
  useEffect(() => {
    reload()
    const offs = [onEvent('query.invalidated', reload), onEvent('library.changed', reload), window.ck.on('core.reconnected', reload)]
    return () => offs.forEach((o) => o())
  }, [reload])
  return data
}

export type SuggestField = 'name' | 'cast' | 'venue' | 'city' | 'country'

/** Existing values for an input's autocomplete (refetched as the text changes). */
export function useSuggestions(field: SuggestField, q: string, enabled: boolean): string[] {
  const [items, setItems] = useState<string[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    void rpc('shows.suggest', { field, q: q.slice(0, 200), limit: 12 })
      .then((r) => live && setItems(r))
      .catch(logged('shows.suggest'))
    return () => {
      live = false
    }
  }, [field, q, enabled])
  return items
}

/** 'YYYY-MM-DD' → localized date ("17 Kas 2026"). */
export const fmtEventDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(getLocale(), { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

let clipboard: EventDetails | null = null
export const hasCopiedDetails = () => clipboard !== null

/** "Copy Event Details": the focused photo's details. */
export async function copyDetails(): Promise<void> {
  const id = useApp.getState().focusId
  if (id === null) return
  const d = await rpc('shows.get', { id }).catch(logged('shows.get', null))
  if (!d) {
    useApp.getState().toast(t('shows.nothingToCopy'), 'info')
    return
  }
  clipboard = d
  useApp.getState().toast(t('shows.copied'), 'success')
}

/** "Paste Event Details": the copied details replace those of every selected photo (one undo step). */
export async function pasteDetails(): Promise<void> {
  const sel = selectionDto()
  const d = clipboard
  if (!sel || !d) return
  await run(() => rpc('shows.set', { sel, ...d }))
}
