/**
 * Pure layout math for the aspect-preserving grid styles (justified rows, masonry columns) and their keyboard
 * neighbours. Positions live in typed arrays so 100k-tile layouts stay small and recompute in a few ms.
 * Tile tops are non-decreasing in index for both layouts, so visible ranges are found by binary search.
 */

export const DEFAULT_ASPECT = 1.5
/** Extreme panoramas/slivers are clamped (and cropped by object-cover) so one image can't collapse a row. */
const MIN_ASPECT = 0.25
const MAX_ASPECT = 5

export interface TileRects {
  kind: 'justified' | 'masonry'
  n: number
  x: Float32Array
  y: Float32Array
  w: Float32Array
  h: Float32Array
  /** Total content height including padding. */
  height: number
  /** Tallest tile (visible-range search margin). */
  maxH: number
}

export interface JustifiedLayout extends TileRects {
  kind: 'justified'
  /** First tile index of each row (plus a sentinel `n` at the end). */
  rowStart: Int32Array
  rows: number
}

export interface MasonryLayout extends TileRects {
  kind: 'masonry'
  col: Uint16Array
  cols: number
}

export type PositionedLayout = JustifiedLayout | MasonryLayout

const clampAspect = (a: number) => (a > 0 && Number.isFinite(a) ? Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, a)) : DEFAULT_ASPECT)

/**
 * Justified rows (Google Photos / Lightroom style): each row is scaled so its tiles exactly fill `width - 2·pad`;
 * a row closes at whichever break (with or without the next tile) gives a height closer to `target`. The last row
 * keeps `target` height and is not stretched.
 */
export function justify(aspect: (i: number) => number, n: number, width: number, target: number, gap: number, pad: number): JustifiedLayout {
  const avail = Math.max(1, width - pad * 2)
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const w = new Float32Array(n)
  const h = new Float32Array(n)
  const starts: number[] = []
  let top = pad
  let maxH = 0
  let i = 0
  while (i < n) {
    const start = i
    let sum = 0
    let full = false
    while (i < n) {
      const a = clampAspect(aspect(i))
      const count = i - start
      if (count > 0 && (sum + a) * target + gap * count > avail) {
        const hWith = (avail - gap * count) / (sum + a)
        const hWithout = (avail - gap * (count - 1)) / sum
        if (Math.abs(Math.log(hWith / target)) < Math.abs(Math.log(hWithout / target))) {
          sum += a
          i++
        }
        full = true
        break
      }
      sum += a
      i++
    }
    const count = i - start
    // A lone over-wide tile also fills the row (scaled down).
    if (!full && sum * target + gap * (count - 1) > avail) full = true
    const rowH = full ? (avail - gap * (count - 1)) / sum : target
    let left = pad
    for (let k = start; k < i; k++) {
      const tw = clampAspect(aspect(k)) * rowH
      x[k] = left
      y[k] = top
      w[k] = full && k === i - 1 ? pad + avail - left : tw // absorb float drift in the last tile
      h[k] = rowH
      left += tw + gap
    }
    starts.push(start)
    maxH = Math.max(maxH, rowH)
    top += rowH + gap
  }
  starts.push(n)
  return { kind: 'justified', n, x, y, w, h, height: (n ? top - gap : top) + pad, maxH, rowStart: Int32Array.from(starts), rows: starts.length - 1 }
}

/** Masonry columns of width ≈ `target`; each tile goes to the currently shortest column (so tops never decrease). */
export function masonry(aspect: (i: number) => number, n: number, width: number, target: number, gap: number, pad: number): MasonryLayout {
  const avail = Math.max(1, width - pad * 2)
  const cols = Math.max(1, Math.floor((avail + gap) / (target + gap)))
  const colW = (avail - gap * (cols - 1)) / cols
  const heights = new Float64Array(cols).fill(pad)
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const w = new Float32Array(n)
  const h = new Float32Array(n)
  const col = new Uint16Array(n)
  let maxH = 0
  for (let i = 0; i < n; i++) {
    let c = 0
    for (let k = 1; k < cols; k++) if (heights[k] < heights[c]) c = k
    const th = colW / clampAspect(aspect(i))
    x[i] = pad + c * (colW + gap)
    y[i] = heights[c]
    w[i] = colW
    h[i] = th
    col[i] = c
    heights[c] += th + gap
    maxH = Math.max(maxH, th)
  }
  let bottom = pad
  for (const v of heights) bottom = Math.max(bottom, v)
  return { kind: 'masonry', n, x, y, w, h, height: (n ? bottom - gap : bottom) + pad, maxH, col, cols }
}

function lowerBound(a: Float32Array, n: number, v: number): number {
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (a[mid] < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Indices [first, end) of tiles intersecting the band [top, bottom). */
export function visibleRange(l: TileRects, top: number, bottom: number): [number, number] {
  return [lowerBound(l.y, l.n, top - l.maxH), lowerBound(l.y, l.n, bottom)]
}

/** Row of a tile in a justified layout. */
export function rowOf(l: JustifiedLayout, index: number): number {
  let lo = 0
  let hi = l.rows - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (l.rowStart[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * Keyboard ↑/↓ target: justified → the tile in the adjacent row whose centre is nearest horizontally;
 * masonry → the next tile in the same column. Returns `index` when there is nothing in that direction.
 */
export function verticalNeighbor(l: PositionedLayout, index: number, dir: 1 | -1): number {
  if (index < 0 || index >= l.n) return index
  const cx = l.x[index] + l.w[index] / 2
  if (l.kind === 'masonry') {
    for (let k = index + dir; k >= 0 && k < l.n; k += dir) if (l.col[k] === l.col[index]) return k
    return index
  }
  const r = rowOf(l, index) + dir
  if (r < 0 || r >= l.rows) return index
  let best = l.rowStart[r]
  let bestD = Infinity
  for (let k = l.rowStart[r]; k < l.rowStart[r + 1]; k++) {
    const d = Math.abs(l.x[k] + l.w[k] / 2 - cx)
    if (d < bestD) {
      bestD = d
      best = k
    }
  }
  return best
}

/** PageUp/PageDown: repeat ↑/↓ until the focus moved at least `distance` px vertically (or hit the end). */
export function pageNeighbor(l: PositionedLayout, index: number, dir: 1 | -1, distance: number): number {
  if (index < 0 || index >= l.n) return index
  const y0 = l.y[index]
  let cur = index
  for (let step = 0; step < 10000; step++) {
    const next = verticalNeighbor(l, cur, dir)
    if (next === cur) break
    cur = next
    if (Math.abs(l.y[cur] - y0) >= distance) break
  }
  return cur
}
