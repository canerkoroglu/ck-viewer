import { create } from 'zustand'

/** Browsing-UX overlay state (slideshow, compare) and the zoom command bus shared by viewer and compare. */

export interface SlideshowOptions {
  /** Seconds per photo. */
  interval: number
  shuffle: boolean
  loop: boolean
  transition: 'crossfade' | 'none'
  captions: boolean
}

const OPTS_KEY = 'ck.slideshow'
const DEFAULT_OPTS: SlideshowOptions = { interval: 5, shuffle: false, loop: true, transition: 'crossfade', captions: true }

function loadOpts(): SlideshowOptions {
  try {
    const raw = JSON.parse(localStorage.getItem(OPTS_KEY) ?? '{}') as Partial<SlideshowOptions>
    return {
      interval: typeof raw.interval === 'number' && raw.interval >= 1 && raw.interval <= 120 ? raw.interval : DEFAULT_OPTS.interval,
      shuffle: typeof raw.shuffle === 'boolean' ? raw.shuffle : DEFAULT_OPTS.shuffle,
      loop: typeof raw.loop === 'boolean' ? raw.loop : DEFAULT_OPTS.loop,
      transition: raw.transition === 'none' ? 'none' : 'crossfade',
      captions: typeof raw.captions === 'boolean' ? raw.captions : DEFAULT_OPTS.captions
    }
  } catch {
    return DEFAULT_OPTS
  }
}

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
  slideOpts: loadOpts(),
  compare: null,
  setSlideOpts(p) {
    const slideOpts = { ...get().slideOpts, ...p }
    localStorage.setItem(OPTS_KEY, JSON.stringify(slideOpts))
    set({ slideOpts })
  },
  set: (k, v) => set({ [k]: v } as Partial<UxState>)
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
