import { create } from 'zustand'
import { parseSlideshowOptions, type SlideshowOptions } from './prefs'

/** Browsing-UX overlay state (slideshow, compare) and the zoom command bus shared by viewer and compare. */

const OPTS_KEY = 'ck.slideshow'

export interface SlideshowRun {
  ids: number[]
  /** Position in `ids` to start from. */
  start: number
}

interface UxState {
  slideshow: SlideshowRun | null
  slideOpts: SlideshowOptions
  /** 2–4 photo ids being compared. */
  compare: number[] | null
  setSlideOpts(p: Partial<SlideshowOptions>): void
  set<K extends 'slideshow' | 'compare'>(k: K, v: UxState[K]): void
}

export const useUx = create<UxState>((set, get) => ({
  slideshow: null,
  slideOpts: parseSlideshowOptions(localStorage.getItem(OPTS_KEY)),
  compare: null,
  setSlideOpts(p) {
    const slideOpts = { ...get().slideOpts, ...p }
    localStorage.setItem(OPTS_KEY, JSON.stringify(slideOpts))
    set({ slideOpts })
  },
  set: (k, v) => set((s) => ({ ...s, [k]: v }))
}))

/** Zoom requests from the View menu (Mod+= / Mod+-) and Mod+0, routed to whichever photo surface is on top. */
export type ZoomRequest = 1 | -1 | 'fit'
const zoomSubs = new Set<(z: ZoomRequest) => void>()
export const zoomBus = {
  on(cb: (z: ZoomRequest) => void): () => void {
    zoomSubs.add(cb)
    return () => zoomSubs.delete(cb)
  },
  emit(z: ZoomRequest): void {
    for (const cb of zoomSubs) cb(z)
  }
}

/** Catalog settings the viewer reads on every keypress (kept current by the feature's init()). */
export const viewerPrefs = { autoAdvance: false }
