import { useCallback, useEffect, useState } from 'react'
import type { PhotoDetailDTO } from '@shared/types'
import type { FocusPhotoDTO } from '@shared/contract/people'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { AUTO_ZOOM, type Point } from './focus'

/** Culling data: cached photo details and focus rows (invalidated by Core events) and the hooks reading them. */

const DETAIL_CAP = 200
const details = new Map<number, Promise<PhotoDetailDTO | null>>()
const focusData = new Map<number, Promise<FocusPhotoDTO | null>>()
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  onEvent('photo.changed', ({ ids }) => ids.forEach((i) => (details.delete(i), focusData.delete(i))))
  onEvent('people.changed', () => focusData.clear())
  onEvent('library.changed', () => (details.clear(), focusData.clear()))
}

function cap<T>(m: Map<number, T>): void {
  while (m.size > DETAIL_CAP) m.delete(m.keys().next().value!)
}

export function detailOf(id: number): Promise<PhotoDetailDTO | null> {
  wire()
  let p = details.get(id)
  if (!p) {
    p = rpc('photo.detail', { id }).catch(logged('cull.detail', null))
    details.set(id, p)
    cap(details)
  }
  return p
}

/** Focus rows for `ids`, one request for the ones not cached yet. */
export function focusOf(ids: number[]): Promise<(FocusPhotoDTO | null)[]> {
  wire()
  const missing = ids.filter((id) => !focusData.has(id))
  if (missing.length) {
    const batch = rpc('people.focus', { ids: missing }).catch(logged<FocusPhotoDTO[]>('cull.focus', []))
    for (const id of missing)
      focusData.set(
        id,
        batch.then((rows) => rows.find((r) => r.photoId === id) ?? null)
      )
    cap(focusData)
  }
  return Promise.all(ids.map((id) => focusData.get(id)!))
}

export const focusOne = (id: number): Promise<FocusPhotoDTO | null> => focusOf([id]).then((r) => r[0])

/** `load(id)` for the current id; the previous value stays until a reload for the same id resolves. */
export function useAsync<T>(id: number | null, load: (id: number) => Promise<T | null>, rev: number): T | null {
  const [st, setSt] = useState<{ id: number; v: T | null } | null>(null)
  useEffect(() => {
    if (id === null) return
    let live = true
    void load(id).then((v) => live && setSt({ id, v }))
    return () => {
      live = false
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `rev` (tile revision) only triggers a reload; event-invalidated caches then return fresh data
  }, [id, load, rev])
  return st && st.id === id ? st.v : null
}

/** All ids of the open query (≤ 100k ints), refetched when the query changes. */
export function useQueryIds(queryId: string | null, total: number): number[] | null {
  const [st, setSt] = useState<{ queryId: string; total: number; ids: number[] } | null>(null)
  useEffect(() => {
    if (!queryId) return
    let live = true
    void rpc('query.ids', { queryId })
      .then((ids) => live && setSt({ queryId, total, ids }))
      .catch(logged('cull.queryIds'))
    return () => {
      live = false
    }
  }, [queryId, total])
  return st && st.queryId === queryId ? st.ids : null
}

/** 100 % zoom of photo `id` (a clicked point or {@link AUTO_ZOOM}); moving to another photo clears it. */
export function useZoom(id: number | null): { zoom: Point | null; setZoom: (z: Point | null) => void; toggleZoom: () => void } {
  const [st, setSt] = useState<{ id: number | null; at: Point } | null>(null)
  // Render-phase reset (not an effect): a zoom never comes back when returning to its photo.
  if (st && st.id !== id) setSt(null)
  const zoom = st && st.id === id ? st.at : null
  const setZoom = useCallback((at: Point | null) => setSt(at && { id, at }), [id])
  const toggleZoom = useCallback(() => setSt((s) => (s && s.id === id ? null : { id, at: AUTO_ZOOM })), [id])
  return { zoom, setZoom, toggleZoom }
}
