import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { tiles, useTilesVersion } from '../lib/tiles'
import { rpc } from '../lib/rpc'
import { logged } from '../lib/report'
import { setHoverPhoto } from '../lib/hover'
import { useApp } from '../stores/app'
import { TileSlot } from '../features/viewer/PhotoTile'
import { useVisibleHint } from '../features/viewer/hooks'
import { DEFAULT_ASPECT, justify, masonry, pageNeighbor, verticalNeighbor, visibleRange, type PositionedLayout } from '../features/viewer/layout'
import { positionedHits, uniformHits } from '../features/viewer/marquee'
import { MarqueeRect, useMarquee, type MarqueeStart } from '../features/viewer/useMarquee'

/**
 * Virtualized thumbnail grid (BRW-02) in four styles: square (cropped) and fit (letterboxed) uniform cells,
 * justified rows and masonry columns (aspect-preserving; positions from `library.queryAspects`). Tiles come from
 * the window cache; visible ranges are reported so missing thumbnails jump the queue.
 */

/** Keyboard geometry for App.tsx's arrow handling; `vertical`/`page` are set by aspect-preserving styles. */
export const gridMetrics: {
  cols: number
  rowsVisible: number
  vertical: ((index: number, dir: 1 | -1) => number) | null
  page: ((index: number, dir: 1 | -1) => number) | null
} = { cols: 1, rowsVisible: 1, vertical: null, page: null }
const GAP = 6
const PAD = 10

function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(800)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [ref])
  return width
}

/** Grid → map hover sync: publish the photo under the pointer (tiles carry `data-photo-id`). */
const hoverHandlers = {
  onMouseOver(e: MouseEvent) {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-photo-id]') : null
    setHoverPhoto(el ? Number(el.dataset.photoId) : null, 'grid')
  },
  onMouseLeave() {
    setHoverPhoto(null, 'grid')
  }
}

/** Marquee selection (BRW-08) starts on empty space only: dragging a tile is drag-and-drop. */
const startOnEmpty = (t: Element): MarqueeStart => (t.closest('[data-photo-id]') ? null : 'empty')

export function Grid() {
  const style = useApp((s) => s.tileStyle)
  return style === 'justified' || style === 'masonry' ? <PositionedGrid kind={style} /> : <UniformGrid cover={style === 'square'} />
}

function UniformGrid({ cover }: { cover: boolean }) {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const size = useApp((s) => s.thumbSize)
  const focusIndex = useApp((s) => s.focusIndex)
  const scrollRef = useRef<HTMLDivElement>(null)
  const width = useWidth(scrollRef)
  useTilesVersion()

  const cols = Math.max(1, Math.floor((width - PAD * 2 + GAP) / (size + GAP)))
  const cell = Math.floor((width - PAD * 2 - GAP * (cols - 1)) / cols)
  const rows = Math.ceil(total / cols)
  gridMetrics.cols = cols
  gridMetrics.vertical = null
  gridMetrics.page = null

  const virt = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => cell + GAP,
    overscan: 3,
    paddingStart: PAD,
    paddingEnd: PAD
  })
  useEffect(() => virt.measure(), [cell, virt])

  const items = virt.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0
  gridMetrics.rowsVisible = Math.max(1, last - first - 1)

  useEffect(() => {
    tiles.ensure(first * cols, (last + 4) * cols)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new query resets the tile cache: re-request the visible window
  }, [first, last, cols, queryId])
  useVisibleHint(queryId, total, first * cols, Math.max(1, (last + 2 - first) * cols))

  // Keep focused tile in view (only when focus or the column count moves, not on every scroll).
  const revealRow = useEffectEvent((row: number) => {
    if (row < first + 1 || row > last - 1) virt.scrollToIndex(row, { align: 'auto' })
  })
  useEffect(() => revealRow(Math.floor(focusIndex / cols)), [focusIndex, cols])
  const marquee = useMarquee(scrollRef, { hitTest: (r) => uniformHits(r, { cols, cell, gap: GAP, pad: PAD, total }), startOn: startOnEmpty })

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto overflow-x-hidden outline-none"
      role="grid"
      aria-rowcount={rows}
      aria-colcount={cols}
      tabIndex={0}
      id="ck-grid"
      {...hoverHandlers}
      onMouseDown={marquee.onMouseDown}
      onClickCapture={marquee.onClickCapture}
    >
      <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
        {marquee.rect && <MarqueeRect r={marquee.rect} />}
        {items.map((row) => (
          <div key={row.key} role="row" className="absolute left-0 flex" style={{ top: row.start, height: cell, left: PAD, gap: GAP }}>
            {Array.from({ length: cols }, (_, c) => {
              const index = row.index * cols + c
              if (index >= total) return null
              return <TileSlot key={c} index={index} size={cell} square={cover} />
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Display aspect ratios of the open query (×1000; 0 = unknown), fetched once per query. */
function useAspects(queryId: string | null): number[] | null {
  const [state, setState] = useState<{ queryId: string; a: number[] } | null>(null)
  useEffect(() => {
    if (!queryId) return
    let live = true
    void rpc('library.queryAspects', { queryId })
      .then((a) => live && setState({ queryId, a }))
      .catch(logged('grid.aspects'))
    return () => {
      live = false
    }
  }, [queryId])
  return state?.queryId === queryId ? state.a : null
}

const OVERSCAN_PX = 600

function PositionedGrid({ kind }: { kind: 'justified' | 'masonry' }) {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const size = useApp((s) => s.thumbSize)
  const focusIndex = useApp((s) => s.focusIndex)
  const scrollRef = useRef<HTMLDivElement>(null)
  const width = useWidth(scrollRef)
  const tilesVersion = useTilesVersion()
  const aspects = useAspects(queryId)
  const [view, setView] = useState({ top: 0, h: 800 })

  // Until Core's aspect list arrives, lay out from loaded tiles (re-run as windows load: `tiles` is an external
  // cache, `fallbackRev` is its change signal).
  const fallbackRev = aspects ? 0 : tilesVersion
  const layout: PositionedLayout = useMemo(() => {
    const aspect = (i: number) => {
      const v = aspects?.[i]
      if (v) return v / 1000
      const t = tiles.get(i)
      return t?.w && t.h ? t.w / t.h : DEFAULT_ASPECT
    }
    return kind === 'justified' ? justify(aspect, total, width, size, GAP, PAD) : masonry(aspect, total, width, size, GAP, PAD)
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- fallbackRev invalidates reads of the external tile cache
  }, [kind, aspects, total, width, size, fallbackRev])

  const [first, end] = visibleRange(layout, view.top - OVERSCAN_PX, view.top + view.h + OVERSCAN_PX)
  const [vFirst] = visibleRange(layout, view.top, view.top + view.h)
  const focusVisible = focusIndex < layout.n && layout.y[focusIndex] + layout.h[focusIndex] > view.top && layout.y[focusIndex] < view.top + view.h
  const anchor = focusVisible ? focusIndex : Math.min(vFirst, Math.max(0, layout.n - 1))

  // Keep the anchor tile (focused if visible, else the first visible) at the same screen offset across relayouts.
  const prev = useRef<{ layout: PositionedLayout; anchor: number } | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    const before = prev.current
    // Same query re-laid out (aspects arrived, resize, size change): keep the anchor's on-screen offset.
    if (el && before && before.layout !== layout && before.layout.n === layout.n && before.anchor < layout.n) {
      el.scrollTop = Math.max(0, layout.y[before.anchor] - (before.layout.y[before.anchor] - el.scrollTop))
    }
  }, [layout])
  // Runs after the adjustment above: remember this commit's layout and anchor for the next relayout.
  useLayoutEffect(() => {
    prev.current = { layout, anchor }
  }, [layout, anchor])

  useEffect(() => {
    gridMetrics.vertical = (i, dir) => verticalNeighbor(layout, i, dir)
    gridMetrics.page = (i, dir) => pageNeighbor(layout, i, dir, Math.max(100, view.h * 0.9))
    gridMetrics.cols = layout.kind === 'masonry' ? layout.cols : Math.max(1, Math.round(layout.n / Math.max(1, layout.rows)))
    gridMetrics.rowsVisible = Math.max(1, Math.floor(view.h / (size + GAP)))
  }, [layout, view.h, size])
  useEffect(
    () => () => {
      gridMetrics.vertical = null
      gridMetrics.page = null
    },
    []
  )

  useEffect(() => {
    tiles.ensure(first - 50, end + 200)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new query resets the tile cache: re-request the visible window
  }, [first, end, queryId])
  useVisibleHint(queryId, total, vFirst, Math.max(1, end - vFirst))

  // Keep the focused tile in view when focus moves (relayouts keep the anchor instead).
  const revealFocus = useEffectEvent((index: number) => {
    const el = scrollRef.current
    if (!el || index >= layout.n) return
    const y = layout.y[index]
    const h = layout.h[index]
    if (y - GAP < el.scrollTop) el.scrollTop = Math.max(0, y - PAD)
    else if (y + h + GAP > el.scrollTop + el.clientHeight) el.scrollTop = y + h + PAD - el.clientHeight
  })
  useEffect(() => revealFocus(focusIndex), [focusIndex])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let raf = 0
    const update = () => {
      raf = 0
      setView({ top: el.scrollTop, h: el.clientHeight })
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [])

  const marquee = useMarquee(scrollRef, { hitTest: (r) => positionedHits(layout, r), startOn: startOnEmpty })

  const cells = []
  for (let i = first; i < end; i++)
    cells.push(
      <TileSlot key={i} index={i} size={layout.w[i]} height={layout.h[i]} square style={{ position: 'absolute', left: layout.x[i], top: layout.y[i] }} />
    )
  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto overflow-x-hidden outline-none"
      role="grid"
      aria-rowcount={total}
      tabIndex={0}
      id="ck-grid"
      {...hoverHandlers}
      onMouseDown={marquee.onMouseDown}
      onClickCapture={marquee.onClickCapture}
    >
      <div style={{ height: layout.height, position: 'relative' }}>
        {cells}
        {marquee.rect && <MarqueeRect r={marquee.rect} />}
      </div>
    </div>
  )
}
