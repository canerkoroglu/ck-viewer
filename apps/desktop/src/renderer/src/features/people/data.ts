import { useCallback, useEffect, useRef, useState } from 'react'
import type { EventName } from '@shared/contract'
import type { PeopleSummaryDTO, PersonDTO } from '@shared/contract/people'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'

/** Data hooks and shared actions for the people feature. */

/** Load + reload on events (coalesced). `deps` re-run the loader. */
export function useLive<T>(load: () => Promise<T>, events: EventName[], initial: T, deps: unknown[] = []): { data: T; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T>(initial)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const reload = useCallback(() => {
    const n = ++seq.current
    void load()
      .then((d) => n === seq.current && setData(d))
      .catch(() => undefined)
      .finally(() => n === seq.current && setLoading(false))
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
  }, [reload]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data, reload, loading }
}

export const usePeople = (includeHidden = false) => useLive<PersonDTO[]>(() => rpc('people.list', { includeHidden }), ['people.changed'], [], [includeHidden])

export const useSummary = () =>
  useLive<PeopleSummaryDTO | null>(() => rpc('people.summary', {}), ['people.changed', 'settings.changed', 'ai.models.changed'], null)

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'success', undoable = true) =>
  useApp.getState().toast(m, kind, undoable ? { label: 'Undo', run: () => void undoAction() } : undefined)

/** Run a people mutation with a success toast (+ Undo) or an error toast. */
export async function act<T>(fn: () => Promise<T>, message: string | ((r: T) => string), undoable = true): Promise<T | null> {
  try {
    const r = await fn()
    toast(typeof message === 'string' ? message : message(r), 'success', undoable)
    return r
  } catch (e) {
    toast(errMessage(e), 'error', false)
    return null
  }
}

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)

export function openPerson(p: { id: number; name: string }): void {
  useApp.getState().go({ view: 'person', label: p.name, params: { id: p.id } })
}

export function openCluster(id: number): void {
  useApp.getState().go({ view: 'cluster', label: 'Unknown person', params: { id } })
}

export function personPhotos(p: { id: number; name: string }): void {
  useApp.getState().go({ view: 'browse', source: { kind: 'person', id: p.id }, label: p.name })
}
