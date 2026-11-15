import { useEffect, useState } from 'react'
import { onEvent, rpc } from '../../lib/rpc'
import { useHover } from '../../lib/hover'
import { reportError } from '../../lib/report'

/**
 * Map side of map ↔ grid hover sync: photo coordinates (cached, bulk-prefetched for the photos-in-view strip,
 * cleared on `geo.changed`), the hovered photo's point for map surfaces, and the marker the photo belongs to.
 */

type Origin = 'grid' | 'map' | 'strip'
type Point = { lat: number; lon: number }

const MAX_CACHE = 5000
/** null = known to have no location. */
const cache = new Map<number, Point | null>()
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  onEvent('geo.changed', () => cache.clear())
}

/** Resolve and cache coordinates for these photos (one round trip). */
export async function prefetchLocations(ids: number[]): Promise<void> {
  wire()
  const need = [...new Set(ids)].filter((id) => !cache.has(id)).slice(0, 1000)
  if (!need.length) return
  const got = new Map((await rpc('find.locate', { ids: need })).map((p) => [p.id, p]))
  for (const id of need) {
    const p = got.get(id)
    cache.set(id, p ? { lat: p.lat, lon: p.lon } : null)
  }
  for (const k of cache.keys()) {
    if (cache.size <= MAX_CACHE) break
    cache.delete(k)
  }
}

export interface HoverPoint extends Point {
  photoId: number
  origin: Origin
}

/** Where the photo hovered on one of `from` surfaces is (null when nothing / no location / other origin). */
export function useHoverPoint(from: readonly Origin[]): HoverPoint | null {
  const photoId = useHover((s) => s.photoId)
  const origin = useHover((s) => s.origin)
  const [pt, setPt] = useState<HoverPoint | null>(null)
  const active = photoId !== null && origin !== null && from.includes(origin)
  // Nothing (relevant) hovered: clear during render rather than in an extra effect pass.
  if (!active && pt !== null) setPt(null)
  useEffect(() => {
    if (!active || photoId === null || origin === null) return
    const settle = () => {
      const p = cache.get(photoId)
      setPt(p ? { ...p, photoId, origin } : null)
    }
    if (cache.has(photoId)) return void settle()
    let alive = true
    // Short delay: sweeping across the grid shouldn't fire a lookup per tile passed over.
    const t = window.setTimeout(() => {
      prefetchLocations([photoId])
        .then(() => alive && settle())
        .catch((e) => {
          reportError('map.hoverLocate', e)
          if (alive) setPt(null)
        })
    }, 40)
    return () => {
      alive = false
      window.clearTimeout(t)
    }
  }, [active, photoId, origin])
  return active ? pt : null
}

export interface ScreenMarker<K> {
  key: K
  x: number
  y: number
  /** Representative photo of the marker. */
  photoId: number
}

/**
 * The marker a hovered photo belongs to: its own marker (single photo or cluster representative), else the
 * nearest marker within `maxPx` of its projected point — Supercluster merges points within its radius (56 px),
 * so the nearest cluster centre is the one that absorbed it.
 */
export function markerFor<K>(markers: Iterable<ScreenMarker<K>>, target: { x: number; y: number; photoId: number }, maxPx = 112): K | null {
  let best: K | null = null
  let bestD = maxPx
  for (const m of markers) {
    if (m.photoId === target.photoId) return m.key
    const d = Math.hypot(m.x - target.x, m.y - target.y)
    if (d <= bestD) {
      best = m.key
      bestD = d
    }
  }
  return best
}

const RING_ATTR = 'data-hover-ring'

/** Pulse ring on a marker element (thumbnail markers are rounded squares, count markers circles). */
export function setMarkerRing(el: HTMLElement, on: boolean, square: boolean): void {
  el.querySelectorAll(`[${RING_ATTR}]`).forEach((n) => n.remove())
  el.style.zIndex = on ? '20' : ''
  if (!on) return
  const shape = square ? 'rounded-lg' : 'rounded-full'
  for (const cls of [`-inset-2 animate-ping ${shape}`, `-inset-1 ${shape}`]) {
    const ring = document.createElement('span')
    ring.setAttribute(RING_ATTR, '')
    ring.className = `pointer-events-none absolute border-2 border-warn ${cls}`
    el.appendChild(ring)
  }
}
