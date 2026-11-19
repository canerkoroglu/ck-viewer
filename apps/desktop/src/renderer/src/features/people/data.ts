import { useCallback, useEffect, useRef, useState } from 'react'
import type { EventName } from '@shared/contract'
import type { MergeSuggestionDTO, PeopleSummaryDTO, PersonDTO } from '@shared/contract/people'
import { onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { dropSummary } from './logic'
import { useFaceUi } from './store'
import { t } from '@shared/i18n'

/** Data hooks and shared actions for the people feature. */

/** Load + reload on events (coalesced). `deps` re-run the loader; `events` is a fixed list per call site. */
export function useLive<T>(load: () => Promise<T>, events: EventName[], initial: T, deps: unknown[] = []): { data: T; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T>(initial)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const reload = useCallback(() => {
    const n = ++seq.current
    void load()
      .then((d) => {
        if (n === seq.current) setData(d)
      })
      .catch(logged('people.load'))
      .finally(() => {
        if (n === seq.current) setLoading(false)
      })
  }, deps) // oxlint-disable-line react/use-memo, react-hooks/exhaustive-deps -- caller-supplied dependency list (generic hook)
  useEffect(() => {
    reload()
    let timer: number | undefined
    const later = () => {
      clearTimeout(timer)
      timer = window.setTimeout(reload, 250)
    }
    const offs = events.map((e) => onEvent(e, later))
    return () => {
      clearTimeout(timer)
      offs.forEach((o) => o())
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- `events` is a literal per call site (new array each render, same content): subscriptions follow `reload`
  }, [reload])
  return { data, reload, loading }
}

export const usePeople = (includeHidden = false) => useLive<PersonDTO[]>(() => rpc('people.list', { includeHidden }), ['people.changed'], [], [includeHidden])

export const useSummary = () =>
  useLive<PeopleSummaryDTO | null>(() => rpc('people.summary', {}), ['people.changed', 'settings.changed', 'ai.models.changed'], null)

/** Likely duplicates (all, or those involving `personId`); off while recognition is off. */
export const useMergeSuggestions = (enabled: boolean, personId?: number) =>
  useLive<MergeSuggestionDTO[]>(
    () => (enabled ? rpc('people.mergeSuggestions', personId ? { personId, limit: 10 } : { limit: 20 }) : Promise.resolve([])),
    ['people.changed'],
    [],
    [enabled, personId]
  )

/**
 * Run a people mutation with a success toast (+ Undo) or an error toast. `undoable` says whether core pushed an undo
 * entry for this result: offering Undo otherwise would revert an unrelated earlier action.
 */
export async function act<T>(fn: () => Promise<T>, message: string | ((r: T) => string), undoable: boolean | ((r: T) => boolean) = true): Promise<T | null> {
  try {
    const r = await fn()
    const canUndo = typeof undoable === 'function' ? undoable(r) : undoable
    useApp
      .getState()
      .toast(typeof message === 'string' ? message : message(r), 'success', canUndo ? { label: t('common.undo'), run: () => void undoAction() } : undefined)
    return r
  } catch (e) {
    toastError(e, 'people.action')
    return null
  }
}

export function openPerson(p: { id: number; name: string }): void {
  useApp.getState().go({ view: 'person', label: p.name, params: { id: p.id } })
}

export function openCluster(id: number): void {
  useApp.getState().go({ view: 'cluster', label: t('people.nav.unknownPerson'), params: { id } })
}

export function personPhotos(p: { id: number; name: string }): void {
  useApp.getState().go({ view: 'browse', source: { kind: 'person', id: p.id }, label: p.name })
}

/**
 * Photos dropped onto a person (BRW-09): unambiguous faces are assigned; photos with no or several open faces open
 * in the viewer with face boxes, where clicking a box (or drawing one) assigns that face to the person.
 */
export async function dropOnPerson(p: { id: number; name: string }, photoIds: number[]): Promise<void> {
  try {
    const r = await rpc('people.dropPhotos', { personId: p.id, photoIds })
    const st = useApp.getState()
    st.toast(dropSummary(p.name, r), 'success', r.assigned ? { label: t('common.undo'), run: () => void undoAction() } : undefined)
    if (!r.ambiguous.length) return
    useFaceUi.getState().set({ assignTo: { personId: p.id, name: p.name } })
    const label = t('people.nav.pickFace', { name: p.name })
    st.go({ view: 'browse', source: { kind: 'ids', ids: r.ambiguous, label }, label })
    useApp.getState().set('viewerOpen', true)
    // Picking ends with the viewer (or Escape in the overlay).
    const off = useApp.subscribe((s) => {
      if (s.viewerOpen) return
      off()
      useFaceUi.getState().set({ assignTo: null })
    })
  } catch (e) {
    toastError(e, 'people.dropPhotos')
  }
}
