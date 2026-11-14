import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { CloudOff, Flag, Heart, Play, Star, X } from 'lucide-react'
import type { TileDTO } from '@shared/types'
import { tiles, useTilesVersion } from '../lib/tiles'
import { rgbHex, thumbHashUrl, thumbUrl, tierFor } from '../lib/thumb'
import { fmtDuration, fmtTaken } from '../lib/format'
import { native, rpc } from '../lib/rpc'
import { isSelected, useApp } from '../stores/app'
import { LABEL_COLORS, cx } from './ui'
import { photoContextMenu } from './contextMenu'

/** Virtualized thumbnail grid (BRW-02): rows virtualized, tiles from the window cache, viewport-priority thumbnails. */

export const gridMetrics = { cols: 1, rowsVisible: 1 }
const GAP = 6
const PAD = 10

export const PHOTO_DRAG_TYPE = 'application/x-ck-photos'

export function Grid() {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const size = useApp((s) => s.thumbSize)
  const square = useApp((s) => s.square)
  const focusIndex = useApp((s) => s.focusIndex)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  useTilesVersion()

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const cols = Math.max(1, Math.floor((width - PAD * 2 + GAP) / (size + GAP)))
  const cell = Math.floor((width - PAD * 2 - GAP * (cols - 1)) / cols)
  const rows = Math.ceil(total / cols)
  gridMetrics.cols = cols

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
  }, [first, last, cols, queryId])

  // Tell Core what is visible so missing thumbnails jump the queue.
  useEffect(() => {
    if (!queryId || !total) return
    const t = setTimeout(() => void rpc('query.visible', { queryId, start: first * cols, count: (last - first + 2) * cols }).catch(() => undefined), 120)
    return () => clearTimeout(t)
  }, [first, last, cols, queryId, total])

  // Keep focused tile in view.
  useEffect(() => {
    const row = Math.floor(focusIndex / cols)
    if (row < first + 1 || row > last - 1) virt.scrollToIndex(row, { align: 'auto' })
  }, [focusIndex, cols]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto overflow-x-hidden" role="grid" aria-rowcount={rows} aria-colcount={cols} tabIndex={0} id="ck-grid">
      <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
        {items.map((row) => (
          <div key={row.key} role="row" className="absolute left-0 flex" style={{ top: row.start, height: cell, left: PAD, gap: GAP }}>
            {Array.from({ length: cols }, (_, c) => {
              const index = row.index * cols + c
              if (index >= total) return null
              return <TileCell key={c} index={index} size={cell} square={square} />
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

function TileCell({ index, size, square }: { index: number; size: number; square: boolean }) {
  const t = tiles.get(index)
  const selected = useApp((s) => (t ? isSelected(s.sel, t.id) : false))
  const focused = useApp((s) => s.focusIndex === index)
  if (!t) return <div style={{ width: size, height: size }} className="rounded-[3px] bg-panel-2/60" />
  return <Tile t={t} index={index} size={size} square={square} selected={selected} focused={focused} />
}

const Tile = memo(function Tile({
  t,
  index,
  size,
  square,
  selected,
  focused
}: {
  t: TileDTO
  index: number
  size: number
  square: boolean
  selected: boolean
  focused: boolean
}) {
  const placeholder = thumbHashUrl(t.th)
  const src = thumbUrl(t.id, tierFor(size), t.tv)
  // Keyed by src: a cached image can fire `load` before effects run, so a reset-on-change effect would hide it forever.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const loaded = loadedSrc === src

  const onClick = useCallback(
    (e: MouseEvent) => {
      const st = useApp.getState()
      if (e.shiftKey && st.sel.anchor !== null) {
        const a = Math.min(st.sel.anchor, index)
        const b = Math.max(st.sel.anchor, index)
        const ids: number[] = []
        for (let i = a; i <= b; i++) {
          const x = tiles.get(i)
          if (x) ids.push(x.id)
        }
        st.select(t.id, index, 'range', ids)
      } else st.select(t.id, index, e.metaKey || e.ctrlKey ? 'toggle' : 'single')
    },
    [t.id, index]
  )
  const onDouble = useCallback(() => {
    const st = useApp.getState()
    st.select(t.id, index, 'single')
    st.set('viewerOpen', true)
  }, [t.id, index])
  const onContext = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      const st = useApp.getState()
      if (!isSelected(st.sel, t.id)) st.select(t.id, index, 'single')
      void photoContextMenu()
    },
    [t.id, index]
  )
  const onDragStart = useCallback(
    (e: DragEvent) => {
      const st = useApp.getState()
      if (!isSelected(st.sel, t.id)) st.select(t.id, index, 'single')
      const s = useApp.getState().sel
      const ids = s.all ? [t.id] : [...s.ids]
      if (e.altKey) {
        // ⌥-drag: hand the original files to the OS (Finder, other apps).
        e.preventDefault()
        void native('drag.start', { ids })
        return
      }
      e.dataTransfer.setData(PHOTO_DRAG_TYPE, JSON.stringify(ids))
      e.dataTransfer.effectAllowed = 'copyLink'
    },
    [t.id, index]
  )

  return (
    <div
      role="gridcell"
      aria-selected={selected}
      aria-label={`${t.name}, ${fmtTaken(t.taken, false)}${t.rating ? `, ${t.rating} stars` : ''}`}
      draggable
      onDragStart={onDragStart}
      onClick={onClick}
      onDoubleClick={onDouble}
      onContextMenu={onContext}
      className={cx(
        'group relative shrink-0 overflow-hidden rounded-[3px]',
        selected ? 'ring-2 ring-accent ring-offset-1 ring-offset-bg' : focused ? 'ring-1 ring-fg/50' : ''
      )}
      style={{ width: size, height: size, background: rgbHex(t.rgb) ?? 'var(--ck-panel-2)' }}
    >
      {placeholder && !loaded && <img src={placeholder} alt="" className={cx('absolute inset-0 h-full w-full', square ? 'object-cover' : 'object-contain')} draggable={false} />}
      <img
        src={src}
        alt=""
        decoding="async"
        loading="lazy"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        className={cx('absolute inset-0 h-full w-full transition-opacity duration-150', square ? 'object-cover' : 'object-contain', loaded ? 'opacity-100' : 'opacity-0', t.off && 'grayscale opacity-60')}
      />
      {t.label && <div className="absolute inset-x-0 bottom-0 h-[3px]" style={{ background: LABEL_COLORS[t.label] }} />}
      <div className="pointer-events-none absolute inset-x-0 bottom-[3px] flex items-end justify-between px-1.5 pb-1 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
        <div className="flex items-center gap-0.5">
          {t.rating > 0 &&
            Array.from({ length: t.rating }, (_, i) => <Star key={i} size={10} fill="#f5c518" stroke="#f5c518" />)}
        </div>
        <div className="flex items-center gap-1">
          {t.flag === 'pick' && <Flag size={11} fill="white" />}
          {t.flag === 'reject' && <X size={13} strokeWidth={3} className="text-err" />}
          {t.fav && <Heart size={11} fill="#ff375f" stroke="#ff375f" />}
        </div>
      </div>
      <div className="pointer-events-none absolute right-1 top-1 flex gap-1">
        {t.off && <CloudOff size={13} className="text-white drop-shadow" />}
        {t.mt === 'video' && (
          <span className="flex items-center gap-0.5 rounded bg-black/60 px-1 text-[10px] text-white">
            <Play size={9} fill="white" />
            {fmtDuration(t.dur)}
          </span>
        )}
        {t.mt === 'raw' && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">RAW</span>}
        {(t.fmt === 'heic' || t.fmt === 'heif') && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">HEIC</span>}
        {t.score !== undefined && <span className="rounded bg-accent/80 px-1 text-[9px] font-semibold text-white">{Math.round(t.score * 100)}%</span>}
      </div>
    </div>
  )
})
