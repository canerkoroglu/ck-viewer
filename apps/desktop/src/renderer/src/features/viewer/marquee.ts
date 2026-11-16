import { visibleRange, type TileRects } from './layout'

/**
 * Marquee (rubber-band) selection geometry (BRW-08), pure: rectangles in scroll-content pixels ↔ tile indices for the
 * uniform grid, the aspect-preserving layouts and list rows, plus how a marquee combines with the prior selection.
 */

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Point {
  x: number
  y: number
}

/** Normalized rectangle spanned by two corners. */
export function rectOf(a: Point, b: Point): Rect {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) }
}

export interface UniformGeometry {
  cols: number
  /** Cell edge (cells are square: width = height). */
  cell: number
  gap: number
  /** Left/top padding before the first cell. */
  pad: number
  total: number
}

/** Uniform grid cells intersecting `r` (row-major, ascending). */
export function uniformHits(r: Rect, g: UniformGeometry): number[] {
  const step = g.cell + g.gap
  const rows = Math.ceil(g.total / g.cols)
  const r0 = Math.max(0, Math.floor((r.top - g.pad) / step))
  const r1 = Math.min(rows - 1, Math.floor((r.bottom - g.pad) / step))
  const c0 = Math.max(0, Math.floor((r.left - g.pad) / step))
  const c1 = Math.min(g.cols - 1, Math.floor((r.right - g.pad) / step))
  const out: number[] = []
  for (let row = r0; row <= r1; row++) {
    const top = g.pad + row * step
    // The band may end in the gap below / start in the gap above a row.
    if (!(r.top < top + g.cell && r.bottom > top)) continue
    for (let c = c0; c <= c1; c++) {
      const left = g.pad + c * step
      if (!(r.left < left + g.cell && r.right > left)) continue
      const i = row * g.cols + c
      if (i < g.total) out.push(i)
    }
  }
  return out
}

/** Justified / masonry tiles intersecting `r` (ascending). */
export function positionedHits(l: TileRects, r: Rect): number[] {
  const [first, end] = visibleRange(l, r.top, r.bottom)
  const out: number[] = []
  for (let i = first; i < end; i++) {
    if (l.x[i] < r.right && l.x[i] + l.w[i] > r.left && l.y[i] < r.bottom && l.y[i] + l.h[i] > r.top) out.push(i)
  }
  return out
}

/** Full-width list rows (`rowH` tall, starting at `top`) intersecting the vertical band of `r`. */
export function rowHits(r: Rect, top: number, rowH: number, total: number): number[] {
  if (r.bottom <= top || total <= 0) return []
  const a = Math.max(0, Math.floor((r.top - top) / rowH))
  // A bottom edge exactly on a row boundary does not touch the next row.
  const b = Math.min(total - 1, Math.ceil((r.bottom - top) / rowH) - 1)
  const out: number[] = []
  for (let i = a; i <= b; i++) out.push(i)
  return out
}

/** Plain drag replaces the selection, Shift adds to it, Cmd/Ctrl toggles the swept tiles. */
export type MarqueeMode = 'replace' | 'add' | 'toggle'

export interface SelectionLike {
  all: boolean
  ids: Set<number>
  exclude: Set<number>
  anchor: number | null
}

/** Selection after sweeping `hits` (photo ids) over `base` (the selection when the drag started). */
export function marqueeSelection(base: SelectionLike, hits: number[], mode: MarqueeMode, anchor: number | null): SelectionLike {
  if (mode === 'replace') return { all: false, ids: new Set(hits), exclude: new Set(), anchor }
  if (base.all) {
    const exclude = new Set(base.exclude)
    for (const id of hits) {
      if (mode === 'add') exclude.delete(id)
      else if (exclude.has(id)) exclude.delete(id)
      else exclude.add(id)
    }
    return { all: true, ids: new Set(), exclude, anchor }
  }
  const ids = new Set(base.ids)
  for (const id of hits) {
    if (mode === 'add') ids.add(id)
    else if (ids.has(id)) ids.delete(id)
    else ids.add(id)
  }
  return { all: false, ids, exclude: new Set(), anchor }
}
