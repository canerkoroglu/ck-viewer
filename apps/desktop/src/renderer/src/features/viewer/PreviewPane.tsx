import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { rpc } from '../../lib/rpc'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { useApp } from '../../stores/app'
import { gridMetrics } from '../../components/Grid'
import { PhotoPreview } from './MediaParts'
import { TileSlot } from './PhotoTile'
import { warmAround } from './prefetch'
import { stepNeighbors } from './steps'

/**
 * Browse preview layouts (ACDSee / Bridge style): a resizable preview pane right of or below the current layout
 * (grid / list / timeline stay keyboard-navigable), or filmstrip mode — big preview above a one-row strip.
 */

const MIN_PANE = 200
const STRIP_TILE = 84
const STRIP_GAP = 6

const openViewer = () => {
  const st = useApp.getState()
  if (st.total) st.set('viewerOpen', true)
}

/** Big preview of the focused photo; warms the neighbours so arrowing through the grid stays instant. */
function FocusedPreview() {
  const focusIndex = useApp((s) => s.focusIndex)
  const total = useApp((s) => s.total)
  const last = useRef(focusIndex)
  useEffect(() => {
    const dir = focusIndex >= last.current ? 1 : -1
    last.current = focusIndex
    tiles.ensure(focusIndex - 5, focusIndex + 5)
    warmAround(focusIndex, stepNeighbors(dir), null)
  }, [focusIndex])
  if (!total) return null
  return (
    <div className="h-full w-full bg-black/90">
      <PhotoPreview index={focusIndex} autoPlay={false} onOpen={openViewer} />
    </div>
  )
}

function Splitter({ axis, containerRef }: { axis: 'x' | 'y'; containerRef: RefObject<HTMLDivElement | null> }) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = containerRef.current?.getBoundingClientRect()
    if (!box) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const extent = axis === 'x' ? box.width : box.height
      const raw = axis === 'x' ? box.right - ev.clientX : box.bottom - ev.clientY
      useApp.getState().set('previewSize', Math.round(Math.max(MIN_PANE, Math.min(extent - MIN_PANE, raw))))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }
  return (
    <div
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label="Resize preview"
      onPointerDown={onPointerDown}
      onDoubleClick={() => useApp.getState().set('previewSize', 420)}
      className={axis === 'x' ? 'w-1 shrink-0 cursor-col-resize bg-line hover:bg-accent' : 'h-1 shrink-0 cursor-row-resize bg-line hover:bg-accent'}
    />
  )
}

/** Wraps the browse layout with the chosen preview pane (or replaces it with filmstrip mode). */
export function PreviewLayout({ children }: { children: ReactNode }) {
  const mode = useApp((s) => s.previewPane)
  const size = useApp((s) => s.previewSize)
  const ref = useRef<HTMLDivElement>(null)
  if (mode === 'off') return <>{children}</>
  if (mode === 'filmstrip') return <FilmstripMode />
  const right = mode === 'right'
  return (
    <div ref={ref} className={right ? 'flex h-full' : 'flex h-full flex-col'}>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
      <Splitter axis={right ? 'x' : 'y'} containerRef={ref} />
      <div className="min-h-0 min-w-0 shrink-0" style={right ? { width: size } : { height: size }} aria-label="Preview">
        <FocusedPreview />
      </div>
    </div>
  )
}

/** Filmstrip browse mode: big preview on top, horizontally virtualized single-row strip below (←/→ navigate). */
function FilmstripMode() {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const focusIndex = useApp((s) => s.focusIndex)
  const stripRef = useRef<HTMLDivElement>(null)
  useTilesVersion()
  const virt = useVirtualizer({
    horizontal: true,
    count: total,
    getScrollElement: () => stripRef.current,
    estimateSize: () => STRIP_TILE + STRIP_GAP,
    overscan: 8,
    paddingStart: 8,
    paddingEnd: 8
  })
  const items = virt.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0
  // Arrow keys in App.tsx: one "row" = the whole strip, so ↑/↓ also step by one.
  gridMetrics.cols = 1
  gridMetrics.rowsVisible = Math.max(1, last - first - 1)
  gridMetrics.vertical = null
  gridMetrics.page = null
  useEffect(() => tiles.ensure(first - 20, last + 60), [first, last, queryId])
  useEffect(() => {
    if (!queryId || !total) return
    const t = setTimeout(() => void rpc('query.visible', { queryId, start: first, count: last - first + 1 }).catch(() => undefined), 120)
    return () => clearTimeout(t)
  }, [first, last, queryId, total])
  useEffect(() => {
    if (focusIndex <= first || focusIndex >= last) virt.scrollToIndex(focusIndex, { align: 'center' })
  }, [focusIndex]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        <FocusedPreview />
      </div>
      <div
        ref={stripRef}
        id="ck-grid"
        role="grid"
        aria-label="Filmstrip"
        tabIndex={0}
        className="shrink-0 overflow-x-auto overflow-y-hidden border-t border-line bg-panel outline-none"
        style={{ height: STRIP_TILE + 20 }}
        onWheel={(e) => {
          // Vertical wheel scrolls the strip sideways.
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        <div style={{ width: virt.getTotalSize(), height: '100%', position: 'relative' }}>
          {items.map((it) => (
            <TileSlot key={it.key} index={it.index} size={STRIP_TILE} square style={{ position: 'absolute', left: it.start, top: 10 }} />
          ))}
        </div>
      </div>
    </div>
  )
}
