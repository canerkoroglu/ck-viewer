import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import { tiles } from '../../lib/tiles'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { useLatest } from './hooks'
import { marqueeSelection, rectOf, type MarqueeMode, type Point, type Rect } from './marquee'

/**
 * Marquee selection for a scrolling, virtualized photo surface (grid / list, BRW-08). A drag from where `startOn`
 * allows draws a rectangle in content coordinates; `hitTest` maps it to query indices, so tiles scrolled out of
 * view stay selected. Near the top/bottom edge the surface auto-scrolls. Ids of swept tiles whose window is not
 * cached are resolved through `query.ids` when the drag ends.
 */

/** Where a press may start a marquee: empty space (a click there clears the selection), a row cell, or not at all. */
export type MarqueeStart = 'empty' | 'row' | null

const EDGE = 48
const MAX_SPEED = 40
const CLICK_SLOP = 4

export function useMarquee(
  scrollRef: RefObject<HTMLDivElement | null>,
  o: { hitTest: (r: Rect) => number[]; startOn: (target: Element) => MarqueeStart }
): { rect: Rect | null; onMouseDown: (e: ReactMouseEvent) => void; onClickCapture: (e: ReactMouseEvent) => void } {
  const latest = useLatest(o)
  const [rect, setRect] = useState<Rect | null>(null)
  const suppressClick = useRef(false)
  /** Tears down the running drag (listeners + auto-scroll) without applying it; called on unmount. */
  const abortDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => abortDrag.current?.(), [])

  const onMouseDown = (e: ReactMouseEvent) => {
    const el = scrollRef.current
    suppressClick.current = false
    if (!el || e.button !== 0 || !(e.target instanceof Element)) return
    const kind = latest.current.startOn(e.target)
    if (!kind) return
    const box = el.getBoundingClientRect()
    // Presses on the scrollbars scroll, they don't select.
    if (e.clientX - box.left >= el.clientWidth || e.clientY - box.top >= el.clientHeight) return
    // Keep text selection and HTML drag-and-drop (rows are draggable) out of the sweep; focus as a click would.
    e.preventDefault()
    el.focus({ preventScroll: true })

    const maxX = el.scrollWidth
    const maxY = el.scrollHeight
    const toContent = (p: Point): Point => {
      const b = el.getBoundingClientRect()
      return {
        x: Math.max(0, Math.min(maxX, p.x - b.left + el.scrollLeft)),
        y: Math.max(0, Math.min(maxY, p.y - b.top + el.scrollTop))
      }
    }
    const down = { x: e.clientX, y: e.clientY }
    const start = toContent(down)
    const queryId = useApp.getState().queryId
    const base = useApp.getState().sel
    const mode: MarqueeMode = e.shiftKey ? 'add' : e.metaKey || e.ctrlKey ? 'toggle' : 'replace'
    let pointer = down
    let active = false
    let raf = 0
    let hits: number[] = []
    let shownKey = ''

    /** The drag belongs to the query it started on: a newly opened query must not get its old ids as selection. */
    const stale = () => useApp.getState().queryId !== queryId
    /** Selection from the swept indices (only the ones whose tiles are cached until the drag ends). */
    const apply = (ids: number[]) => {
      const key = `${hits.length}:${ids.length}:${hits[0]}:${hits.at(-1)}`
      if (key === shownKey || stale()) return
      shownKey = key
      useApp.setState({ sel: marqueeSelection(base, ids, mode, hits[0] ?? base.anchor) })
    }
    const update = () => {
      const r = rectOf(start, toContent(pointer))
      setRect(r)
      hits = latest.current.hitTest(r)
      apply(hits.flatMap((i) => tiles.get(i)?.id ?? []))
    }
    const tick = () => {
      const b = el.getBoundingClientRect()
      const dy =
        pointer.y < b.top + EDGE
          ? -Math.min(MAX_SPEED, Math.ceil((b.top + EDGE - pointer.y) / 3))
          : pointer.y > b.bottom - EDGE
            ? Math.min(MAX_SPEED, Math.ceil((pointer.y - b.bottom + EDGE) / 3))
            : 0
      if (dy) {
        const before = el.scrollTop
        el.scrollTop = before + dy
        // The band's far corner follows the content under the (still) pointer.
        if (el.scrollTop !== before) update()
      }
      raf = requestAnimationFrame(tick)
    }
    const move = (ev: MouseEvent) => {
      pointer = { x: ev.clientX, y: ev.clientY }
      if (!active) {
        if (Math.hypot(pointer.x - down.x, pointer.y - down.y) < CLICK_SLOP) return
        active = true
        suppressClick.current = true
        raf = requestAnimationFrame(tick)
      }
      update()
    }
    const finish = async () => {
      if (!hits.length || stale()) return
      const first = hits[0]
      const last = hits[hits.length - 1]
      let ids = hits.map((i) => tiles.get(i)?.id)
      if (ids.some((id) => id === undefined) && queryId) {
        const span = await rpc('query.ids', { queryId, start: first, count: last - first + 1 })
        if (stale()) return
        ids = hits.map((i) => span[i - first])
      }
      const known = ids.filter((id): id is number => id !== undefined)
      // Focus the swept tile nearest the pointer (it is on screen, so focusing does not scroll away).
      const downward = toContent(pointer).y >= start.y
      const focus = downward ? hits.length - 1 : 0
      useApp.setState({ sel: marqueeSelection(base, known, mode, first), focusIndex: hits[focus], focusId: ids[focus] ?? null })
    }
    const detach = () => {
      abortDrag.current = null
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('blur', up)
      cancelAnimationFrame(raf)
    }
    const up = () => {
      detach()
      setRect(null)
      if (active) void finish().catch(logged('marquee.finish'))
      // A plain click on empty space clears the selection (row presses fall through to the row's click).
      else if (kind === 'empty' && mode === 'replace') useApp.getState().selectNone()
    }
    abortDrag.current?.()
    abortDrag.current = detach
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('blur', up)
  }

  /** The click that ends a sweep must not reach the row under the pointer (it would select just that row). */
  const onClickCapture = (e: ReactMouseEvent) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    e.stopPropagation()
  }

  return { rect, onMouseDown, onClickCapture }
}

/** The rubber band itself, positioned in the surface's content box. */
export function MarqueeRect({ r }: { r: Rect }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-20 rounded-[2px] border border-accent bg-accent/15"
      style={{ left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top }}
    />
  )
}
