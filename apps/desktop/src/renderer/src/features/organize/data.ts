import { useCallback, useEffect, useState } from 'react'
import { create } from 'zustand'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '@shared/contract/tags'
import type { RuleNode } from '@shared/query'
import type { MutationResult } from '@shared/contract'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'

/** Shared data hooks and overlay state for the organize feature (tags, albums, smart albums). */

function useLive<T>(load: () => Promise<T>, events: ('tags.changed' | 'albums.changed' | 'query.invalidated' | 'settings.changed')[], initial: T) {
  const [data, setData] = useState<T>(initial)
  const reload = useCallback(
    () =>
      void load()
        .then(setData)
        .catch(() => undefined),
    []
  ) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload()
    const offs = events.map((e) => onEvent(e, reload))
    return () => offs.forEach((o) => o())
  }, [reload]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data, reload }
}

export const useTags = () => useLive<TagDTO[]>(() => rpc('tags.list', {}), ['tags.changed'], [])
export const useAlbums = () => useLive<AlbumDTO[]>(() => rpc('albums.list', {}), ['albums.changed'], [])
export const useSmartAlbums = () => useLive<SmartAlbumDTO[]>(() => rpc('smart.list', {}), ['albums.changed', 'query.invalidated'], [])
export const useQuickSlots = () => useLive<(number | null)[]>(() => rpc('settings.getAll', {}).then((s) => s['tags.quickSlots']), ['settings.changed'], [])

/** Children by parent id (null = roots), preserving list order. */
export function childrenOf<T extends { parentId: number | null }>(items: T[]): Map<number | null, T[]> {
  const m = new Map<number | null, T[]>()
  for (const it of items) {
    const k = it.parentId
    const arr = m.get(k)
    if (arr) arr.push(it)
    else m.set(k, [it])
  }
  return m
}

export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', undoable = false): void {
  useApp.getState().toast(message, kind, undoable ? { label: 'Undo', run: () => void undoAction() } : undefined)
}

/** Run a mutation and toast its result (with Undo) or error. */
export async function run(fn: () => Promise<MutationResult>): Promise<MutationResult | null> {
  try {
    const r = await fn()
    toast(r.label, r.count ? 'success' : 'info', r.undoable && r.count > 0)
    return r
  } catch (e) {
    toast(errMessage(e), 'error')
    return null
  }
}

/** Run an RPC and toast errors; resolves to null on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn()
  } catch (e) {
    toast(errMessage(e), 'error')
    return null
  }
}

// Overlays ---------------------------------------------------------------------------------------

export interface PromptSpec {
  title: string
  label?: string
  initial?: string
  okLabel?: string
  placeholder?: string
  resolve: (v: string | null) => void
}

export interface SmartDraft {
  id?: number
  name: string
  rule: RuleNode
  parentAlbumId: number | null
  note?: string | null
}

interface OverlayState {
  prompt: PromptSpec | null
  smart: SmartDraft | null
  dateShift: boolean
  arrangeAlbum: AlbumDTO | null
  set<K extends 'prompt' | 'smart' | 'dateShift' | 'arrangeAlbum'>(k: K, v: OverlayState[K]): void
}

export const useOverlay = create<OverlayState>((set) => ({
  prompt: null,
  smart: null,
  dateShift: false,
  arrangeAlbum: null,
  set: (k, v) => set({ [k]: v } as Partial<OverlayState>)
}))

/** In-app text prompt (native dialogs have no text input). */
export function promptText(spec: Omit<PromptSpec, 'resolve'>): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>()
  useOverlay.getState().set('prompt', { ...spec, resolve })
  return promise
}

export const EMPTY_RULE: RuleNode = { op: 'and', rules: [{ field: 'rating', cmp: '>=', value: 4 }] }

export function openSmartEditor(draft?: Partial<SmartDraft>): void {
  useOverlay.getState().set('smart', { name: 'New Smart Album', rule: EMPTY_RULE, parentAlbumId: null, ...draft })
}

/** "Save current search as smart album": converts source + filters + search text in Core. */
export async function saveCurrentSearch(): Promise<void> {
  const st = useApp.getState()
  const r = await attempt(() =>
    rpc('smart.fromQuery', { spec: { source: st.nav.source, rules: st.filters ?? undefined, text: st.search.trim() || undefined } })
  )
  if (!r) return
  const name = st.search.trim() ? st.search.trim().slice(0, 60) : st.queryLabel || st.nav.label || 'New Smart Album'
  openSmartEditor({ name, rule: r.rule, note: r.note })
}

/** Path shown to users: 'Places › Italy › Rome'. */
export const prettyPath = (path: string) => path.split('|').join(' › ')

/** Recently applied tags (quick re-apply), persisted per machine. */
export function recentTags(): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem('ck.recentTags') ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []
  } catch {
    return []
  }
}
export function pushRecentTags(ids: number[]): void {
  const next = [...ids, ...recentTags().filter((i) => !ids.includes(i))].slice(0, 12)
  localStorage.setItem('ck.recentTags', JSON.stringify(next))
}
