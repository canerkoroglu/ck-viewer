import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { rpc } from '../../lib/rpc'

/** Small hooks shared by the viewer, compare, list, timeline and preview surfaces. */

/**
 * Run `reset` during render when `key` changes (React's "adjust state when a prop changes" pattern):
 * per-photo state resets in the same render instead of an extra effect pass that paints stale state first.
 */
export function useResetOnChange<K>(key: K, reset: () => void): void {
  const [prev, setPrev] = useState(key)
  if (!Object.is(prev, key)) {
    setPrev(key)
    reset()
  }
}

/** Ref that always holds the latest committed `value` (read it from effects and event handlers, never in render). */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}

export interface Size {
  w: number
  h: number
}

/**
 * Client size of the element behind `ref`, kept current with a ResizeObserver. The element may mount after the
 * hook's component (the viewer renders its stage only once the focused tile is loaded), or be replaced: every commit
 * checks which element the ref holds and observes that one.
 */
export function useElementSize(ref: RefObject<HTMLElement | null>, initial: Size): Size {
  const [size, setSize] = useState(initial)
  const observed = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (observed.current?.el === el) return
    observed.current?.ro.disconnect()
    observed.current = null
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    observed.current = { el, ro }
    measure()
  })
  useEffect(
    () => () => {
      observed.current?.ro.disconnect()
      observed.current = null
    },
    []
  )
  return size
}

/** Persisted string-encoded preference (localStorage) with validation on load. */
export function useStoredState<T>(
  key: string,
  parse: (raw: string) => T | null,
  fallback: T,
  serialize: (v: T) => string
): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = localStorage.getItem(key)
    return (raw === null ? null : parse(raw)) ?? fallback
  })
  useEffect(() => localStorage.setItem(key, serialize(value)), [key, value, serialize])
  return [value, setValue]
}

/**
 * Tell Core which window of the open query is on screen (debounced 120 ms) so it renders those thumbnails first.
 * A priority hint only: it rejects when the query was closed meanwhile, which is harmless.
 */
export function useVisibleHint(queryId: string | null, total: number, start: number, count: number): void {
  useEffect(() => {
    if (!queryId || !total) return
    const t = setTimeout(() => void rpc('query.visible', { queryId, start, count }).catch(() => undefined), 120)
    return () => clearTimeout(t)
  }, [queryId, total, start, count])
}
