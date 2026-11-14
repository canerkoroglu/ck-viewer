import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { DateBucket } from '@shared/contract'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { fmtCount } from '../../lib/format'
import { rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { gridMetrics } from '../../components/Grid'
import { Tabs, cx } from '../../components/ui'
import { TileSlot } from './PhotoTile'
import { bucketLabel, buildTimeline, lastAtOrBefore, rowOfIndex, scrubberTicks, type Density } from './logic'

/**
 * Timeline (BRW-04, UI_UX §4.3): buckets from `query.dateBuckets` under sticky month/year headers,
 * square tiles, right-edge scrubber with year/month ticks, density day/month/year.
 */

const GAP = 4
const PAD = 10
const SCRUB_W = 44
const DENSITY_KEY = 'ck.timeline.density'

function loadDensity(): Density {
  const v = localStorage.getItem(DENSITY_KEY)
  return v === 'month' || v === 'year' ? v : 'day'
}

export function TimelineView() {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const tilesRev = useApp((s) => s.tilesRev)
  const thumbSize = useApp((s) => s.thumbSize)
  const square = useApp((s) => s.square)
  const focusIndex = useApp((s) => s.focusIndex)
  const [density, setDensity] = useState<Density>(loadDensity)
  const [buckets, setBuckets] = useState<DateBucket[]>([])
  const [box, setBox] = useState({ w: 800, h: 600 })
  const scrollRef = useRef<HTMLDivElement>(null)
  useTilesVersion()

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setBox({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!queryId) return setBuckets([])
    let live = true
    void rpc('query.dateBuckets', { queryId, granularity: density })
      .then((b) => live && setBuckets(b))
      .catch(() => live && setBuckets([]))
    return () => {
      live = false
    }
  }, [queryId, tilesRev, total, density])

  // Day groups are small: use smaller tiles so a day reads as a strip; month/year use the grid size.
  const target = density === 'day' ? Math.max(96, thumbSize * 0.8) : thumbSize
  const usable = box.w - PAD * 2 - SCRUB_W
  const cols = Math.max(1, Math.floor((usable + GAP) / (target + GAP)))
  const cell = Math.floor((usable - GAP * (cols - 1)) / cols)
  gridMetrics.cols = cols

  const layout = useMemo(() => buildTimeline(buckets, density, cols, cell, GAP, PAD), [buckets, density, cols, cell])
  const virt = useVirtualizer({
    count: layout.rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => layout.rows[i]?.height ?? cell,
    overscan: 4,
    paddingStart: PAD,
    paddingEnd: PAD
  })
  const rowTops = useMemo(() => Float64Array.from(layout.rows.map((r) => r.top)), [layout])
  useEffect(() => virt.measure(), [layout, virt])
  const items = virt.getVirtualItems()
  const firstRow = layout.rows[items[0]?.index ?? 0]
  const lastRow = layout.rows[items[items.length - 1]?.index ?? 0]
  const firstIdx = firstRow?.start ?? 0
  const lastIdx = lastRow ? lastRow.start + lastRow.count : 0
  gridMetrics.rowsVisible = Math.max(1, Math.floor(box.h / (cell + GAP)))

  useEffect(() => tiles.ensure(firstIdx - cols * 2, lastIdx + cols * 4), [firstIdx, lastIdx, cols, queryId])
  useEffect(() => {
    if (!queryId || !total) return
    const t = setTimeout(
      () => void rpc('query.visible', { queryId, start: firstIdx, count: Math.min(2000, lastIdx - firstIdx + 1) }).catch(() => undefined),
      120
    )
    return () => clearTimeout(t)
  }, [firstIdx, lastIdx, queryId, total])

  useEffect(() => {
    const r = rowOfIndex(layout.rows, focusIndex)
    if (r < 0) return
    const el = scrollRef.current
    const row = layout.rows[r]
    if (el && (row.top < el.scrollTop + 40 || row.top + row.height > el.scrollTop + el.clientHeight)) virt.scrollToIndex(r, { align: 'auto' })
  }, [focusIndex, layout]) // eslint-disable-line react-hooks/exhaustive-deps

  const [scrollTop, setScrollTop] = useState(0)
  const stickyBucket = layout.rows.length ? (layout.rows[lastAtOrBefore(rowTops, scrollTop)]?.bucket ?? 0) : -1
  const stickyKey = stickyBucket >= 0 ? buckets[stickyBucket]?.key : undefined
  const stickyMajor = stickyKey ? (density === 'day' ? stickyKey.slice(0, 7) : density === 'month' ? stickyKey.slice(0, 4) : stickyKey) : undefined

  const changeDensity = (d: Density) => {
    localStorage.setItem(DENSITY_KEY, d)
    setDensity(d)
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="text-[11px] text-muted">Group by</span>
        <Tabs<Density>
          value={density}
          onChange={changeDensity}
          tabs={[
            { id: 'day', label: 'Day' },
            { id: 'month', label: 'Month' },
            { id: 'year', label: 'Year' }
          ]}
        />
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="h-full overflow-y-auto overflow-x-hidden [&::-webkit-scrollbar]:hidden"
          style={{ paddingRight: SCRUB_W }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          role="grid"
          aria-label="Timeline"
          aria-rowcount={layout.rows.length}
          aria-multiselectable
          tabIndex={0}
          id="ck-grid"
        >
          <div style={{ height: Math.max(layout.height, virt.getTotalSize()), position: 'relative' }}>
            {items.map((it) => {
              const row = layout.rows[it.index]
              if (!row) return null
              if (row.kind === 'major')
                return (
                  <div
                    key={it.key}
                    role="row"
                    className="absolute flex items-end pb-1.5 text-[17px] font-semibold"
                    style={{ top: row.top, height: row.height, left: PAD, right: PAD }}
                  >
                    <h2 role="rowheader">{bucketLabel(row.key, 'major', density)}</h2>
                  </div>
                )
              if (row.kind === 'minor') {
                const big = density === 'year' || (density === 'month' && row.key === 'unknown')
                return (
                  <div
                    key={it.key}
                    role="row"
                    className="absolute flex items-end gap-2 pb-1"
                    style={{ top: row.top, height: row.height, left: PAD, right: PAD }}
                  >
                    <h3 role="rowheader" className={cx(big ? 'text-[15px] font-semibold' : 'text-[12px] font-medium text-muted')}>
                      {bucketLabel(row.key, 'minor', density)}
                    </h3>
                    <span className="pb-px text-[11px] text-faint tabular">{fmtCount(row.count)}</span>
                  </div>
                )
              }
              return (
                <div key={it.key} role="row" className="absolute flex" style={{ top: row.top, height: cell, left: PAD, gap: GAP }}>
                  {Array.from({ length: row.count }, (_, c) => (
                    <TileSlot key={c} index={row.start + c} size={cell} square={square} />
                  ))}
                </div>
              )
            })}
          </div>
        </div>
        {stickyMajor && scrollTop > PAD + 8 && (
          <div
            className="pointer-events-none absolute left-0 top-0 flex h-9 items-center border-b border-line bg-bg/90 px-[10px] text-[14px] font-semibold backdrop-blur"
            style={{ right: SCRUB_W }}
            aria-hidden
          >
            {bucketLabel(stickyMajor, density === 'year' ? 'minor' : 'major', density)}
          </div>
        )}
        <Scrubber
          buckets={buckets}
          bucketTops={layout.bucketTops}
          contentHeight={layout.height}
          viewport={box.h}
          scrollTop={scrollTop}
          density={density}
          onJump={(offset) => scrollRef.current?.scrollTo({ top: offset })}
        />
      </div>
    </div>
  )
}

function Scrubber({
  buckets,
  bucketTops,
  contentHeight,
  viewport,
  scrollTop,
  density,
  onJump
}: {
  buckets: DateBucket[]
  bucketTops: number[]
  contentHeight: number
  viewport: number
  scrollTop: number
  density: Density
  onJump: (offset: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [trackH, setTrackH] = useState(400)
  const [hover, setHover] = useState<{ y: number; label: string } | null>(null)
  const dragging = useRef(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setTrackH(el.clientHeight))
    ro.observe(el)
    setTrackH(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  const ticks = useMemo(() => scrubberTicks(buckets, bucketTops, contentHeight, trackH), [buckets, bucketTops, contentHeight, trackH])
  const tops = useMemo(() => Float64Array.from(bucketTops), [bucketTops])
  if (contentHeight <= viewport || !buckets.length) return null

  const scale = trackH / contentHeight
  const labelAt = (y: number) => {
    const b = buckets[lastAtOrBefore(tops, y / scale)]
    return b ? bucketLabel(b.key.length > 7 ? b.key.slice(0, 7) : b.key, 'major', density) : ''
  }
  const jumpTo = (clientY: number) => {
    const r = ref.current!.getBoundingClientRect()
    const y = Math.max(0, Math.min(trackH, clientY - r.top))
    // Snap to the bucket under the pointer so headers land at the top.
    const bi = lastAtOrBefore(tops, y / scale)
    onJump(y >= trackH - 1 ? contentHeight : (bucketTops[bi] ?? 0))
    setHover({ y, label: labelAt(y) })
  }
  const onDown = (e: RPointerEvent) => {
    dragging.current = true
    e.currentTarget.setPointerCapture(e.pointerId)
    jumpTo(e.clientY)
  }
  const onMove = (e: RPointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const y = Math.max(0, Math.min(trackH, e.clientY - r.top))
    if (dragging.current) jumpTo(e.clientY)
    else setHover({ y, label: labelAt(y) })
  }
  const thumbTop = scrollTop * scale
  const thumbH = Math.max(6, viewport * scale)
  const yearIdx = (dir: 1 | -1) => {
    const ys = ticks.years
    const cur = ys.findIndex((t) => t.offset > scrollTop + 1)
    const i = dir > 0 ? (cur < 0 ? ys.length - 1 : cur) : Math.max(0, (cur < 0 ? ys.length : cur) - 2)
    return ys[i]
  }

  return (
    <div
      ref={ref}
      role="scrollbar"
      aria-label="Timeline scrubber"
      aria-orientation="vertical"
      aria-controls="ck-grid"
      aria-valuemin={0}
      aria-valuemax={Math.round(contentHeight)}
      aria-valuenow={Math.round(scrollTop)}
      aria-valuetext={labelAt(thumbTop)}
      tabIndex={0}
      className="absolute bottom-2 right-0 top-2 cursor-ns-resize select-none"
      style={{ width: SCRUB_W }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (dragging.current = false)}
      onPointerLeave={() => !dragging.current && setHover(null)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        e.stopPropagation()
        const t = yearIdx(e.key === 'ArrowDown' ? 1 : -1)
        if (t) onJump(t.offset)
      }}
    >
      <div className="absolute right-2 top-0 h-full w-px bg-line" />
      <div className="absolute right-[5px] w-[7px] rounded-full bg-fg/25" style={{ top: thumbTop, height: thumbH }} />
      {ticks.months.map((t) => (
        <div key={t.label} className="absolute right-[6px] h-px w-[5px] bg-faint" style={{ top: t.y }} />
      ))}
      {ticks.years.map((t) => (
        <div
          key={t.label}
          className="absolute right-[14px] -translate-y-1/2 text-[10px] font-medium text-muted tabular"
          style={{ top: Math.max(6, Math.min(trackH - 6, t.y)) }}
        >
          {t.label}
        </div>
      ))}
      {hover && (
        <div
          className="pointer-events-none absolute right-[48px] z-20 -translate-y-1/2 whitespace-nowrap rounded-md border border-line bg-elev px-2 py-0.5 text-[12px] shadow-lg"
          style={{ top: hover.y }}
        >
          {hover.label}
        </div>
      )}
    </div>
  )
}
