import { useCallback, useEffect, useRef, useState } from 'react'
import type { EventName } from '@shared/contract'
import type { PeopleSummaryDTO, PersonDTO } from '@shared/contract/people'
import { onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'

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
    let t: number | undefined
    const later = () => {
      clearTimeout(t)
      t = window.setTimeout(reload, 250)
    }
    const offs = events.map((e) => onEvent(e, later))
    return () => {
      clearTimeout(t)
      offs.forEach((o) => o())
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- `events` is a literal per call site (new array each render, same content): subscriptions follow `reload`
  }, [reload])
  return { data, reload, loading }
}

export const usePeople = (includeHidden = false) => useLive<PersonDTO[]>(() => rpc('people.list', { includeHidden }), ['people.changed'], [], [includeHidden])

export const useSummary = () =>
  useLive<PeopleSummaryDTO | null>(() => rpc('people.summary', {}), ['people.changed', 'settings.changed', 'ai.models.changed'], null)

/** Run a people mutation with a success toast (+ Undo) or an error toast. */
export async function act<T>(fn: () => Promise<T>, message: string | ((r: T) => string), undoable = true): Promise<T | null> {
  try {
    const r = await fn()
    useApp
      .getState()
      .toast(typeof message === 'string' ? message : message(r), 'success', undoable ? { label: 'Undo', run: () => void undoAction() } : undefined)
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
  useApp.getState().go({ view: 'cluster', label: 'Unknown person', params: { id } })
}

export function personPhotos(p: { id: number; name: string }): void {
  useApp.getState().go({ view: 'browse', source: { kind: 'person', id: p.id }, label: p.name })
}
