import { z } from 'zod'
import { ViewPrefsSchema, type ViewPrefs } from '@shared/contract/settings'

/**
 * Window-local UI preferences (localStorage `ck.ui`): layout options, panel visibility, tile style. Pure parsing —
 * every field is validated on its own, so one bad value falls back to its default without losing the others.
 */

export const UI_PREFS_KEY = 'ck.ui'

export type Layout = 'grid' | 'list' | 'timeline'
export const LAYOUTS: readonly Layout[] = ['grid', 'list', 'timeline']
/** Grid tile styles: cropped squares, whole image in square cells, justified rows, masonry columns. */
export type TileStyle = 'square' | 'fit' | 'justified' | 'masonry'
export const TILE_STYLES: TileStyle[] = ['square', 'fit', 'justified', 'masonry']
/** When tile overlays (name, stars, label, badges) show. */
export type OverlayMode = 'always' | 'hover' | 'never'
const OVERLAY_MODES: readonly OverlayMode[] = ['always', 'hover', 'never']
/** Browse preview layout: none, pane beside / below the grid, or filmstrip mode (big preview + strip). */
export type PreviewPane = 'off' | 'right' | 'bottom' | 'filmstrip'
export const PREVIEW_PANES: PreviewPane[] = ['off', 'right', 'bottom', 'filmstrip']

/** Field that reads as undefined when missing or invalid. */
const opt = <T extends z.ZodType>(t: T) => t.optional().catch(undefined)

const StoredView = z.object({
  layout: opt(z.enum(LAYOUTS)),
  sort: ViewPrefsSchema.shape.sort.catch(null),
  tileStyle: opt(z.enum(TILE_STYLES)),
  thumbSize: opt(z.number())
})

const StoredPrefs = z.object({
  thumbSize: opt(z.number()),
  square: opt(z.boolean()),
  sidebar: opt(z.boolean()),
  inspector: opt(z.boolean()),
  layout: opt(z.enum(LAYOUTS)),
  tileStyle: opt(z.enum(TILE_STYLES)),
  tileOverlays: opt(z.enum(OVERLAY_MODES)),
  showNames: opt(z.boolean()),
  hoverScrub: opt(z.boolean()),
  previewPane: opt(z.enum(PREVIEW_PANES)),
  previewSize: opt(z.number()),
  stepAll: opt(z.boolean()),
  /** View options of every non-folder source. */
  general: opt(StoredView)
})

export interface UiPrefs {
  sidebar: boolean
  inspector: boolean
  tileOverlays: OverlayMode
  showNames: boolean
  hoverScrub: boolean
  previewPane: PreviewPane
  previewSize: number
  stepAll: boolean
  general: ViewPrefs
}

const clampThumb = (n: number | undefined, fallback: number) => (n === undefined ? fallback : Math.max(64, Math.min(480, Math.round(n))))

function readJson(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? '{}')
  } catch {
    /* corrupt storage: defaults */
    return {}
  }
}

/** Preferences from the stored JSON (null / corrupt / partial data → defaults per field). */
export function parseUiPrefs(raw: string | null): UiPrefs {
  const r = StoredPrefs.safeParse(readJson(raw))
  const p = r.success ? r.data : {}
  // Older builds stored only `square`; the general view options fall back to the top-level fields.
  const style = p.tileStyle ?? (p.square === false ? 'fit' : 'square')
  const layout = p.layout ?? 'grid'
  const thumbSize = clampThumb(p.thumbSize, 180)
  const g = p.general
  return {
    sidebar: p.sidebar ?? true,
    inspector: p.inspector ?? true,
    tileOverlays: p.tileOverlays ?? 'always',
    showNames: p.showNames === true,
    hoverScrub: p.hoverScrub !== false,
    previewPane: p.previewPane ?? 'off',
    previewSize: p.previewSize === undefined ? 420 : Math.max(200, Math.min(1400, p.previewSize)),
    stepAll: p.stepAll === true,
    general: g
      ? { layout: g.layout ?? layout, sort: g.sort, tileStyle: g.tileStyle ?? style, thumbSize: clampThumb(g.thumbSize, thumbSize) }
      : { layout, sort: null, tileStyle: style, thumbSize }
  }
}
