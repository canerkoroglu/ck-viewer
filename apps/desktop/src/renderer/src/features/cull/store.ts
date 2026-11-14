import { create } from 'zustand'
import { cullReducer, EMPTY_CULL, type CullAction, type CullState } from './logic'

/** Culling sessions (per source, kept for the app session) and culling preferences (persisted). */

interface CullStore {
  sessions: Record<string, CullState>
  autoAdvance: boolean
  onlyUnreviewed: boolean
  /** Finishing screen shown for this session key. */
  finished: string | null
  dispatch(key: string, a: CullAction): void
  setPref(k: 'autoAdvance' | 'onlyUnreviewed', v: boolean): void
  setFinished(key: string | null): void
}

const PREFS = 'ck.cull'
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) ?? '{}') as { autoAdvance?: unknown; onlyUnreviewed?: unknown }
  } catch {
    return {}
  }
})()

export const useCull = create<CullStore>((set, get) => ({
  sessions: {},
  autoAdvance: saved.autoAdvance !== false,
  onlyUnreviewed: saved.onlyUnreviewed === true,
  finished: null,
  dispatch(key, a) {
    const cur = get().sessions[key] ?? EMPTY_CULL
    const next = cullReducer(cur, a)
    if (next !== cur) set({ sessions: { ...get().sessions, [key]: next } })
  },
  setPref(k, v) {
    set({ [k]: v } as Pick<CullStore, typeof k>)
    const { autoAdvance, onlyUnreviewed } = get()
    localStorage.setItem(PREFS, JSON.stringify({ autoAdvance, onlyUnreviewed }))
  },
  setFinished: (finished) => set({ finished })
}))

export const sessionOf = (key: string): CullState => useCull.getState().sessions[key] ?? EMPTY_CULL
