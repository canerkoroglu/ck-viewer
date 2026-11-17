import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, Columns3 } from 'lucide-react'
import { t as tr } from '@shared/i18n'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { native } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { gridMetrics } from '../../components/Grid'
import { cx } from '../../components/ui'
import { rowDetails, useRowDetailsVersion } from './details'
import { useLatest, useVisibleHint } from './hooks'
import { COLS, DEFAULT_PREFS, clampColWidth, columnsFor, isColId, nextSort, parseColPrefs, toggleColumn, type Col, type ColPrefs } from './listColumns'
import { ListRow, ROW_H } from './ListRows'
import { rowHits } from './marquee'
import { MarqueeRect, useMarquee, type MarqueeStart } from './useMarquee'

/** List (details) view (BRW-03, UI_UX §4.2): virtualized 28 px rows, sortable headers, column chooser, resizable columns. */

const HEADER_H = 28
const STORE_KEY = 'ck.list.columns'

/**
 * Marquee (BRW-08) starts on empty space or on a row's cells other than thumbnail and name (Finder-style: those drag
 * the photos); never on the header.
 */
function startOnList(t: Element): MarqueeStart {
  if (t.closest('[aria-rowindex="1"], button')) return null
  const col = t.closest<HTMLElement>('[role="gridcell"]')?.dataset.col
  if (col === 'thumb' || col === 'name') return null
  return t.closest('[role="row"]') ? 'row' : 'empty'
}

const loadPrefs = (): ColPrefs => parseColPrefs(localStorage.getItem(STORE_KEY))
const savePrefs = (p: ColPrefs) => localStorage.setItem(STORE_KEY, JSON.stringify(p))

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

  const cols = columnsFor(prefs.visible)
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
  useVisibleHint(queryId, total, first, last - first + 1)

  useEffect(() => {
    if (!needsDetail) return
    const ids: number[] = []
    for (let i = first; i <= last; i++) {
      const t = tiles.get(i)
      if (t && !rowDetails.get(t.id)) ids.push(t.id)
    }
    if (ids.length) rowDetails.want(ids)
  }, [first, last, tv, dv, needsDetail])

  // Scroll only when the focus moves out of view, not when the list itself scrolls.
  const visible = useLatest({ first, last })
  useEffect(() => {
    const { first: a, last: b } = visible.current
    if (focusIndex < a + 1 || focusIndex > b - 1) virt.scrollToIndex(focusIndex, { align: 'auto' })
  }, [focusIndex, virt, visible])

  const update = (p: ColPrefs) => {
    setPrefs(p)
    savePrefs(p)
  }

  const marquee = useMarquee(scrollRef, { hitTest: (r) => rowHits(r, HEADER_H, ROW_H, total), startOn: startOnList })

  const onSort = (c: Col) => {
    if (!c.sort) return
    const st = useApp.getState()
    st.setSort(nextSort(st.sort, c.sort))
  }

  const chooser = async () => {
    const r = await native('menu.popup', {
      items: [
        ...COLS.map((c) => ({ id: c.id, label: tr(c.label), type: 'checkbox' as const, checked: prefs.visible.includes(c.id), enabled: c.id !== 'name' })),
        { type: 'separator' },
        { id: '__reset', label: tr('viewer.list.resetColumns') }
      ]
    })
    if (r === '__reset') return update(DEFAULT_PREFS)
    if (isColId(r)) update({ ...prefs, visible: toggleColumn(prefs.visible, r) })
  }

  const startResize = (c: Col, e: RPointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const w0 = widthOf(c)
    let next = prefs
    const move = (ev: PointerEvent) => {
      next = { ...prefs, widths: { ...prefs.widths, [c.id]: clampColWidth(w0 + ev.clientX - x0) } }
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
      aria-label={tr('viewer.list.label')}
      aria-rowcount={total + 1}
      aria-colcount={cols.length}
      aria-multiselectable
      tabIndex={0}
      id="ck-grid"
      onMouseDown={marquee.onMouseDown}
      onClickCapture={marquee.onClickCapture}
    >
      <div style={{ height: virt.getTotalSize(), minWidth: totalWidth, position: 'relative' }}>
        {marquee.rect && <MarqueeRect r={marquee.rect} />}
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-10 flex border-b border-line bg-panel text-[11px] font-medium text-muted"
          style={{ height: HEADER_H, minWidth: totalWidth }}
        >
          {cols.map((c) => {
            const dir = sort && c.sort && sort.key === c.sort ? sort.dir : null
            return (
              <div
                key={c.id}
                role="columnheader"
                aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : c.sort ? 'none' : undefined}
                className="relative flex shrink-0 items-center"
                style={{ width: widthOf(c) }}
              >
                {c.sort ? (
                  <button
                    className={cx('flex h-full min-w-0 flex-1 items-center gap-1 px-2 hover:text-fg', c.align === 'right' && 'justify-end', dir && 'text-fg')}
                    onClick={() => onSort(c)}
                    title={tr('viewer.list.sortBy', { column: tr(c.label) })}
                  >
                    <span className="truncate">{c.id === 'thumb' ? '' : tr(c.label)}</span>
                    {dir && (dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                ) : (
                  <span className={cx('flex min-w-0 flex-1 truncate px-2', c.align === 'right' && 'justify-end')}>{c.id === 'thumb' ? '' : tr(c.label)}</span>
                )}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={tr('viewer.list.resize', { column: tr(c.label) })}
                  className="absolute right-0 top-1 h-[calc(100%-8px)] w-[5px] cursor-col-resize border-r border-line hover:border-accent"
                  onPointerDown={(e) => startResize(c, e)}
                />
              </div>
            )
          })}
          <div className="sticky right-0 flex w-10 shrink-0 items-center justify-center bg-panel">
            <button
              aria-label={tr('viewer.list.chooseColumns')}
              title={tr('viewer.list.chooseColumns')}
              className="rounded p-1 hover:bg-elev hover:text-fg"
              onClick={() => void chooser()}
            >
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
