import { useCallback, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { useElementSize, useResetOnChange } from '../../features/viewer/hooks'
import { ORIGIN, centeredPan, viewerGeometry, wheelZoom, type Geometry, type Point, type Size, type Zoom } from './logic'

export interface ZoomPan extends Geometry {
  box: Size
  zoom: Zoom
  rotation: number
  setRotation(fn: (r: number) => number): void
  /** Record the decoded size; `keep` leaves an already known size alone. */
  setNatural(size: Size, keep: boolean): void
  /** Z / double-click: fit ↔ 100 %. */
  toggleZoom(): void
  /** Zoom keeping the view centre fixed (keys, menu, presets). */
  zoomCentered(next: Zoom): void
  wheelAt(clientX: number, clientY: number, deltaY: number): void
  startDrag(e: MouseEvent): void
  /** Pan while a drag is active. */
  dragTo(e: MouseEvent): void
  endDrag(): void
}

/**
 * Viewer zoom / pan / rotation for one photo on the `stage` element (wheel / drag coordinates are relative to it):
 * everything resets when `photoId` changes. `fallback` is the catalog size used until the image reports its
 * natural size.
 */
export function useZoomPan(stage: RefObject<HTMLDivElement | null>, photoId: number | null, fallback: Size): ZoomPan {
  const box = useElementSize(stage, { w: 1, h: 1 })
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [pan, setPan] = useState<Point>(ORIGIN)
  const [natural, setNaturalState] = useState<Size | null>(null)
  const [rotation, setRotation] = useState(0)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  useResetOnChange(photoId, () => {
    setZoom('fit')
    setPan(ORIGIN)
    setNaturalState(null)
    setRotation(0)
  })

  const g = viewerGeometry(natural, fallback, rotation, box, zoom, pan)
  const { scale } = g

  const zoomCentered = useCallback(
    (next: Zoom) => {
      if (next === 'fit') {
        setZoom('fit')
        setPan(ORIGIN)
        return
      }
      setPan((p) => centeredPan(p, scale, next))
      setZoom(next)
    },
    [scale]
  )

  return {
    ...g,
    box,
    zoom,
    rotation,
    setRotation,
    setNatural: (size, keep) => setNaturalState((n) => (keep ? (n ?? size) : size)),
    // Pan is kept: toggling back from fit returns to the same spot.
    toggleZoom: () => setZoom((z) => (z === 'fit' ? 1 : 'fit')),
    zoomCentered,
    wheelAt: (clientX, clientY, deltaY) => {
      const el = stage.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const next = wheelZoom(scale, deltaY, { x: clientX - r.left, y: clientY - r.top }, box, pan)
      setPan(next.pan)
      setZoom(next.zoom)
    },
    startDrag: (e) => {
      if (zoom === 'fit') return
      drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
    },
    dragTo: (e) => {
      const d = drag.current
      if (d) setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y })
    },
    endDrag: () => {
      drag.current = null
    }
  }
}
