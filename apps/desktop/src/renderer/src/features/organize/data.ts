import { useCallback, useEffect, useState } from 'react'
import { create } from 'zustand'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '@shared/contract/tags'
import type { RuleNode } from '@shared/query'
import type { MutationResult } from '@shared/contract'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { undoAction } from '../../lib/actions'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

/** Shared data hooks and overlay state for the organize feature (tags, albums, smart albums). */

type LiveEvent = 'tags.changed' | 'albums.changed' | 'query.invalidated' | 'settings.changed'

/** Hook over a list loaded from Core and reloaded on `events`; `load`/`events` are module constants, so `reload` is stable. */
function liveData<T>(context: string, load: () => Promise<T>, events: LiveEvent[], initial: T) {
  return function useLiveData() {
    const [data, setData] = useState<T>(initial)
    const reload = useCallback(() => void load().then(setData).catch(logged(context)), [])
    useEffect(() => {
      reload()
      const offs = events.map((e) => onEvent(e, reload))
      return () => offs.forEach((o) => o())
    }, [reload])
    return { data, reload }
  }
}

export const useTags = liveData<TagDTO[]>('organize.tags', () => rpc('tags.list', {}), ['tags.changed'], [])
export const useAlbums = liveData<AlbumDTO[]>('organize.albums', () => rpc('albums.list', {}), ['albums.changed'], [])
export const useSmartAlbums = liveData<SmartAlbumDTO[]>('organize.smartAlbums', () => rpc('smart.list', {}), ['albums.changed', 'query.invalidated'], [])
export const useQuickSlots = liveData<(number | null)[]>(
  'organize.quickSlots',
  () => rpc('settings.getAll', {}).then((s) => s['tags.quickSlots']),
  ['settings.changed'],
  []
)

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
  useApp.getState().toast(message, kind, undoable ? { label: t('common.undo'), run: () => void undoAction() } : undefined)
}

/** Run a mutation and toast its result (with Undo) or error. */
export async function run(fn: () => Promise<MutationResult>): Promise<MutationResult | null> {
  try {
    const r = await fn()
    toast(r.label, r.count ? 'success' : 'info', r.undoable && r.count > 0)
    return r
  } catch (e) {
    toastError(e, 'organize.run')
    return null
  }
}

/** Run an RPC and toast errors; resolves to null on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn()
  } catch (e) {
    toastError(e, 'organize.attempt')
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
  set: (k, v) => {
    const patch: Partial<OverlayState> = {}
    patch[k] = v
    set(patch)
  }
}))

export const anyOverlayOpen = (s: OverlayState) => !!(s.prompt || s.smart || s.dateShift || s.arrangeAlbum)

/** Close every organize overlay (error-boundary dismiss); a pending prompt resolves to null (cancelled). */
export function closeOverlays(): void {
  const { prompt } = useOverlay.getState()
  useOverlay.setState({ prompt: null, smart: null, dateShift: false, arrangeAlbum: null })
  prompt?.resolve(null)
}

/** In-app text prompt (native dialogs have no text input). */
export function promptText(spec: Omit<PromptSpec, 'resolve'>): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>()
  useOverlay.getState().set('prompt', { ...spec, resolve })
  return promise
}

export const EMPTY_RULE: RuleNode = { op: 'and', rules: [{ field: 'rating', cmp: '>=', value: 4 }] }

export function openSmartEditor(draft?: Partial<SmartDraft>): void {
  useOverlay.getState().set('smart', { name: t('organize.smart.defaultName'), rule: EMPTY_RULE, parentAlbumId: null, ...draft })
}

/** "Save current search as smart album": converts source + filters + search text in Core. */
export async function saveCurrentSearch(): Promise<void> {
  const st = useApp.getState()
  const r = await attempt(() =>
    rpc('smart.fromQuery', { spec: { source: st.nav.source, rules: st.filters ?? undefined, text: st.search.trim() || undefined } })
  )
  if (!r) return
  const name = st.search.trim() ? st.search.trim().slice(0, 60) : st.queryLabel || st.nav.label || t('organize.smart.defaultName')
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
    // Missing or hand-edited storage: no recent tags is the right fallback.
    return []
  }
}
export function pushRecentTags(ids: number[]): void {
  const next = [...ids, ...recentTags().filter((i) => !ids.includes(i))].slice(0, 12)
  localStorage.setItem('ck.recentTags', JSON.stringify(next))
}
