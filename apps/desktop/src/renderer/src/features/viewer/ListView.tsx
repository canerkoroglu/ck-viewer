import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, CloudOff, Columns3, Flag, Star, X } from 'lucide-react'
import type { SortKey } from '@shared/query'
import type { TileDTO } from '@shared/types'
import type { RowDetailDTO } from '@shared/contract'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { thumbUrl } from '../../lib/thumb'
import { fmtBytes, fmtExposure, fmtTaken } from '../../lib/format'
import { native, rpc } from '../../lib/rpc'
import { isSelected, useApp } from '../../stores/app'
import { gridMetrics } from '../../components/Grid'
import { LABEL_COLORS, cx } from '../../components/ui'
import { rowDetails, useRowDetailsVersion } from './details'
import { usePhotoHandlers } from './PhotoTile'

/** List (details) view (BRW-03, UI_UX §4.2): virtualized 28 px rows, sortable headers, column chooser, resizable columns. */

const ROW_H = 28
const HEADER_H = 28

type ColId =
  'thumb' | 'name' | 'taken' | 'rating' | 'label' | 'flag' | 'dims' | 'size' | 'type' | 'camera' | 'lens' | 'iso' | 'aperture' | 'shutter' | 'focal' | 'folder'

interface Col {
  id: ColId
  label: string
  width: number
  align?: 'right'
  /** Query-engine sort key; columns without one are not sortable (client-side sorting of a virtual list is not cheap). */
  sort?: SortKey
  /** Needs `query.rowDetails`. */
  detail?: boolean
}

const COLS: Col[] = [
  { id: 'thumb', label: 'Thumbnail', width: 40 },
  { id: 'name', label: 'Name', width: 240, sort: 'name' },
  { id: 'taken', label: 'Date Taken', width: 170, sort: 'taken' },
  { id: 'rating', label: 'Rating', width: 84, sort: 'rating' },
  { id: 'label', label: 'Label', width: 84 },
  { id: 'flag', label: 'Flag', width: 70 },
  { id: 'dims', label: 'Dimensions', width: 104, align: 'right' },
  { id: 'size', label: 'Size', width: 84, align: 'right', sort: 'size', detail: true },
  { id: 'type', label: 'Type', width: 64 },
  { id: 'camera', label: 'Camera', width: 160, detail: true },
  { id: 'lens', label: 'Lens', width: 180, detail: true },
  { id: 'iso', label: 'ISO', width: 60, align: 'right', detail: true },
  { id: 'aperture', label: 'Aperture', width: 70, align: 'right', detail: true },
  { id: 'shutter', label: 'Shutter', width: 76, align: 'right', detail: true },
  { id: 'focal', label: 'Focal', width: 70, align: 'right', detail: true },
  { id: 'folder', label: 'Folder', width: 260, detail: true }
]
const COL_BY_ID = new Map(COLS.map((c) => [c.id, c]))
const DEFAULT_VISIBLE: ColId[] = ['thumb', 'name', 'taken', 'rating', 'label', 'flag', 'dims', 'size', 'type', 'camera', 'folder']
const STORE_KEY = 'ck.list.columns'

interface ColPrefs {
  visible: ColId[]
  widths: Partial<Record<ColId, number>>
}

function loadPrefs(): ColPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as unknown
    if (raw && typeof raw === 'object' && 'visible' in raw && Array.isArray(raw.visible)) {
      const visible = raw.visible.filter((v): v is ColId => typeof v === 'string' && COL_BY_ID.has(v as ColId))
      const widths: Partial<Record<ColId, number>> = {}
      if ('widths' in raw && raw.widths && typeof raw.widths === 'object')
        for (const [k, v] of Object.entries(raw.widths)) if (COL_BY_ID.has(k as ColId) && typeof v === 'number' && v >= 30 && v <= 1000) widths[k as ColId] = v
      if (visible.length) return { visible, widths }
    }
  } catch {
    /* fall through to defaults */
  }
  return { visible: DEFAULT_VISIBLE, widths: {} }
}

const savePrefs = (p: ColPrefs) => localStorage.setItem(STORE_KEY, JSON.stringify(p))

function cameraOf(d: RowDetailDTO): string | null {
  if (!d.model) return d.make
  if (!d.make || d.model.toLowerCase().startsWith(d.make.toLowerCase().split(' ')[0])) return d.model
  return `${d.make} ${d.model}`
}

function typeOf(t: TileDTO): string {
  const f = t.fmt.toUpperCase()
  return t.mt === 'video' ? `${f} · Video` : t.mt === 'raw' ? `${f} · RAW` : f
}

function cell(col: ColId, t: TileDTO, d: RowDetailDTO | undefined) {
  switch (col) {
    case 'thumb':
      return (
        <img
          src={thumbUrl(t.id, 160, t.tv)}
          alt=""
          draggable={false}
          loading="lazy"
          className={cx('h-6 w-8 rounded-[2px] object-cover', t.off && 'grayscale opacity-60')}
        />
      )
    case 'name':
      return (
        <span className="flex min-w-0 items-center gap-1">
          {t.off && <CloudOff size={12} className="shrink-0 text-faint" aria-label="Original unavailable" />}
          <span className="truncate">{t.name}</span>
        </span>
      )
    case 'taken':
      return fmtTaken(t.taken)
    case 'rating':
      return t.rating ? (
        <span className="flex gap-px text-[#f5c518]" aria-label={`${t.rating} stars`}>
          {Array.from({ length: t.rating }, (_, i) => (
            <Star key={i} size={10} fill="currentColor" stroke="currentColor" />
          ))}
        </span>
      ) : (
        <span className="text-faint">—</span>
      )
    case 'label':
      return t.label ? (
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: LABEL_COLORS[t.label] }} />
          {t.label[0].toUpperCase() + t.label.slice(1)}
        </span>
      ) : null
    case 'flag':
      return t.flag === 'pick' ? (
        <span className="flex items-center gap-1">
          <Flag size={11} /> Pick
        </span>
      ) : t.flag === 'reject' ? (
        <span className="flex items-center gap-1 text-err">
          <X size={12} /> Reject
        </span>
      ) : null
    case 'dims':
      return t.w && t.h ? `${t.w} × ${t.h}` : '—'
    case 'size':
      return d ? fmtBytes(d.size) : ''
    case 'type':
      return typeOf(t)
    case 'camera':
      return d ? cameraOf(d) : ''
    case 'lens':
      return d?.lens ?? ''
    case 'iso':
      return d?.iso ? String(d.iso) : ''
    case 'aperture':
      return d?.fNumber ? `ƒ/${d.fNumber}` : ''
    case 'shutter':
      return d?.exposure ? fmtExposure(d.exposure) : ''
    case 'focal':
      return d?.focal ? `${Math.round(d.focal)} mm` : ''
    case 'folder':
      return d?.folder ?? ''
  }
}

export function ListView() {
  const total = useApp((s) => s.total)
  const queryId = useApp((s) => s.queryId)
  const focusIndex = useApp((s) => s.focusIndex)
  const sort = useApp((s) => s.sort)
  const [prefs, setPrefs] = useState(loadPrefs)
  const scrollRef = useRef<HTMLDivElement>(null)
  const tv = useTilesVersion()
  const dv = useRowDetailsVersion()

  useLayoutEffect(() => {
    gridMetrics.cols = 1
  }, [])

  const cols = prefs.visible.map((id) => COL_BY_ID.get(id)!).filter(Boolean)
  const widthOf = (c: Col) => prefs.widths[c.id] ?? c.width
  const totalWidth = cols.reduce((a, c) => a + widthOf(c), 0) + 40
  const needsDetail = cols.some((c) => c.detail)

  const virt = useVirtualizer({
    count: total,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    paddingStart: HEADER_H
  })
  const items = virt.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0
  gridMetrics.rowsVisible = Math.max(1, last - first - 2)

  useEffect(() => tiles.ensure(first - 20, last + 60), [first, last, queryId])

  useEffect(() => {
    if (!queryId || !total) return
    const t = setTimeout(() => void rpc('query.visible', { queryId, start: first, count: last - first + 1 }).catch(() => undefined), 120)
    return () => clearTimeout(t)
  }, [first, last, queryId, total])

  useEffect(() => {
    if (!needsDetail) return
    const ids: number[] = []
    for (let i = first; i <= last; i++) {
      const t = tiles.get(i)
      if (t && !rowDetails.get(t.id)) ids.push(t.id)
    }
    if (ids.length) rowDetails.want(ids)
  }, [first, last, tv, dv, needsDetail])

  useEffect(() => {
    if (focusIndex < first + 1 || focusIndex > last - 1) virt.scrollToIndex(focusIndex, { align: 'auto' })
  }, [focusIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (p: ColPrefs) => {
    setPrefs(p)
    savePrefs(p)
  }

  const onSort = (c: Col) => {
    if (!c.sort) return
    const st = useApp.getState()
    if (st.sort?.key === c.sort) st.setSort({ key: c.sort, dir: st.sort.dir === 'asc' ? 'desc' : 'asc' })
    else st.setSort({ key: c.sort, dir: c.sort === 'name' || (c.sort === 'taken' && !st.sort) ? 'asc' : 'desc' })
  }

  const chooser = async () => {
    const r = await native('menu.popup', {
      items: [
        ...COLS.map((c) => ({ id: c.id, label: c.label, type: 'checkbox' as const, checked: prefs.visible.includes(c.id), enabled: c.id !== 'name' })),
        { type: 'separator' },
        { id: '__reset', label: 'Reset Columns' }
      ]
    })
    if (!r) return
    if (r === '__reset') return update({ visible: DEFAULT_VISIBLE, widths: {} })
    const id = r as ColId
    if (!COL_BY_ID.has(id)) return
    const on = prefs.visible.includes(id)
    // Keep the canonical column order when re-enabling.
    const visible = on ? prefs.visible.filter((v) => v !== id) : COLS.map((c) => c.id).filter((c) => c === id || prefs.visible.includes(c))
    update({ ...prefs, visible })
  }

  const startResize = (c: Col, e: RPointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const w0 = widthOf(c)
    let next = prefs
    const move = (ev: PointerEvent) => {
      next = { ...prefs, widths: { ...prefs.widths, [c.id]: Math.max(30, Math.min(1000, w0 + ev.clientX - x0)) } }
      setPrefs(next)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      savePrefs(next)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-auto"
      role="grid"
      aria-label="Photos list"
      aria-rowcount={total + 1}
      aria-colcount={cols.length}
      aria-multiselectable
      tabIndex={0}
      id="ck-grid"
    >
      <div style={{ height: virt.getTotalSize(), minWidth: totalWidth, position: 'relative' }}>
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-10 flex border-b border-line bg-panel text-[11px] font-medium text-muted"
          style={{ height: HEADER_H, minWidth: totalWidth }}
        >
          {cols.map((c) => {
            const active = sort?.key === c.sort && !!c.sort
            return (
              <div
                key={c.id}
                role="columnheader"
                aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : c.sort ? 'none' : undefined}
                className="relative flex shrink-0 items-center"
                style={{ width: widthOf(c) }}
              >
                {c.sort ? (
                  <button
                    className={cx(
                      'flex h-full min-w-0 flex-1 items-center gap-1 px-2 hover:text-fg',
                      c.align === 'right' && 'justify-end',
                      active && 'text-fg'
                    )}
                    onClick={() => onSort(c)}
                    title={`Sort by ${c.label}`}
                  >
                    <span className="truncate">{c.id === 'thumb' ? '' : c.label}</span>
                    {active && (sort!.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                ) : (
                  <span className={cx('flex min-w-0 flex-1 truncate px-2', c.align === 'right' && 'justify-end')}>{c.id === 'thumb' ? '' : c.label}</span>
                )}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize ${c.label}`}
                  className="absolute right-0 top-1 h-[calc(100%-8px)] w-[5px] cursor-col-resize border-r border-line hover:border-accent"
                  onPointerDown={(e) => startResize(c, e)}
                />
              </div>
            )
          })}
          <div className="sticky right-0 flex w-10 shrink-0 items-center justify-center bg-panel">
            <button aria-label="Choose columns" title="Choose columns" className="rounded p-1 hover:bg-elev hover:text-fg" onClick={() => void chooser()}>
              <Columns3 size={13} />
            </button>
          </div>
        </div>
        {items.map((it) => (
          <ListRow key={it.key} index={it.index} top={it.start} cols={cols} widths={prefs.widths} width={totalWidth} dv={dv} />
        ))}
      </div>
    </div>
  )
}

const ListRow = memo(function ListRow({
  index,
  top,
  cols,
  widths,
  width,
  dv
}: {
  index: number
  top: number
  cols: Col[]
  widths: Partial<Record<ColId, number>>
  width: number
  /** Detail cache version (re-render when details arrive). */
  dv: number
}) {
  void dv
  const t = tiles.get(index)
  const selected = useApp((s) => (t ? isSelected(s.sel, t.id) : false))
  const focused = useApp((s) => s.focusIndex === index)
  if (!t)
    return (
      <div className="absolute left-0 flex items-center border-b border-line/40 px-2" style={{ top, height: ROW_H, width }}>
        <div className="h-3 w-40 rounded bg-panel-2/70" />
      </div>
    )
  return <LoadedRow t={t} index={index} top={top} cols={cols} widths={widths} width={width} selected={selected} focused={focused} />
})

function LoadedRow({
  t,
  index,
  top,
  cols,
  widths,
  width,
  selected,
  focused
}: {
  t: TileDTO
  index: number
  top: number
  cols: Col[]
  widths: Partial<Record<ColId, number>>
  width: number
  selected: boolean
  focused: boolean
}) {
  const h = usePhotoHandlers(t.id, index)
  const d = rowDetails.get(t.id)
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      {...h}
      className={cx(
        'absolute left-0 flex items-center border-b border-line/40 text-[12px]',
        selected ? 'bg-accent/25 text-fg' : index % 2 ? 'bg-panel/40 hover:bg-elev/60' : 'hover:bg-elev/60',
        focused && 'outline outline-1 -outline-offset-1 outline-fg/50',
        t.off && 'text-muted'
      )}
      style={{ top, height: ROW_H, width }}
    >
      {cols.map((c) => (
        <div
          key={c.id}
          role="gridcell"
          className={cx('flex min-w-0 shrink-0 items-center overflow-hidden whitespace-nowrap px-2 tabular', c.align === 'right' && 'justify-end')}
          style={{ width: widths[c.id] ?? c.width }}
        >
          {cell(c.id, t, d)}
        </div>
      ))}
    </div>
  )
}
