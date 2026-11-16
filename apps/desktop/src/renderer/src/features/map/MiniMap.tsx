import { useCallback, useEffect, useRef } from 'react'
import { AttributionControl, Marker, NavigationControl } from 'maplibre-gl'
import { logged } from '../../lib/report'
import { useLatest } from '../viewer/hooks'
import { MlMap } from './maplibre'
import { buildStyle } from './style'
import { setMarkerRing, useHoverPoint } from './hoverSync'

const HOVER_FROM = ['grid', 'strip', 'map'] as const
const NO_HOVER = [] as const

/**
 * Small map for the inspector (static) and the location picker (click/drag to pick). With `hoverSync`, a photo
 * hovered in the grid / map strip shows as a pulsing dot (the map pans to it when it is out of view, and back after).
 * The map is created once per mount; `zoom` and `interactive` are read when it is created / the pin is placed.
 */
export function MiniMap({
  lat,
  lon,
  zoom = 11,
  interactive = false,
  hoverSync = false,
  onPick,
  className
}: {
  lat: number | null
  lon: number | null
  zoom?: number
  interactive?: boolean
  hoverSync?: boolean
  onPick?: (lat: number, lon: number) => void
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const pin = useRef<Marker | null>(null)
  const hoverPin = useRef<Marker | null>(null)
  const panned = useRef(false)
  const props = useLatest({ lat, lon, zoom, interactive, onPick })
  const hoverPt = useHoverPoint(hoverSync ? HOVER_FROM : NO_HOVER)

  /** Show / move / remove the location pin (`move` eases the camera to it). */
  const place = useCallback(
    (la: number | null, lo: number | null, move: boolean) => {
      const m = map.current
      if (!m) return
      if (la === null || lo === null) {
        pin.current?.remove()
        pin.current = null
        return
      }
      const { interactive: draggable, zoom: z } = props.current
      if (!pin.current) {
        pin.current = new Marker({ color: '#0a84ff', draggable }).setLngLat([lo, la]).addTo(m)
        pin.current.on('dragend', () => {
          const ll = pin.current?.getLngLat()
          if (ll) props.current.onPick?.(ll.lat, ll.wrap().lng)
        })
      } else pin.current.setLngLat([lo, la])
      if (move) m.easeTo({ center: [lo, la], zoom: Math.max(m.getZoom(), draggable ? 10 : z), duration: 600 })
    },
    [props]
  )

  useEffect(() => {
    let alive = true
    let ro: ResizeObserver | null = null
    buildStyle({ base: 'vector', terrain: false, buildings: false })
      .then((built) => {
        if (!alive || !box.current) return
        const p = props.current
        const m = new MlMap({
          container: box.current,
          style: built.style,
          center: p.lon !== null && p.lat !== null ? [p.lon, p.lat] : [12, 30],
          zoom: p.lat !== null ? p.zoom : 1.2,
          interactive: p.interactive,
          attributionControl: false
        })
        m.addControl(new AttributionControl({ compact: true, customAttribution: built.attribution }), 'bottom-right')
        // MapLibre opens a compact attribution and only folds it on the first drag; a small or static map never gets one,
        // so the credits would cover the map. Fold it to the (i) button once it exists (load) or switches to compact (resize).
        const fold = () => box.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
        m.on('load', fold)
        m.on('resize', fold)
        if (p.interactive) m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
        // Tile errors (offline, uncached) are expected: the map just shows what is cached.
        m.on('error', () => undefined)
        m.on('click', (e) => props.current.onPick?.(e.lngLat.lat, e.lngLat.wrap().lng))
        map.current = m
        ro = new ResizeObserver(() => m.resize())
        ro.observe(box.current)
        place(p.lat, p.lon, false)
      })
      .catch(logged('minimap.create'))
    return () => {
      alive = false
      ro?.disconnect()
      map.current?.remove()
      map.current = null
      pin.current = null
      hoverPin.current = null
    }
    // Stable refs and callbacks only: one map for the component's lifetime.
  }, [props, place])

  useEffect(() => place(lat, lon, true), [place, lat, lon])

  useEffect(() => {
    const m = map.current
    hoverPin.current?.remove()
    hoverPin.current = null
    if (!m) return
    if (!hoverPt) {
      const { lat: la, lon: lo } = props.current
      if (panned.current && la !== null && lo !== null) m.easeTo({ center: [lo, la], duration: 400 })
      panned.current = false
      return
    }
    const el = document.createElement('div')
    el.className = 'relative h-3.5 w-3.5 rounded-full border-2 border-white bg-warn shadow-[0_1px_4px_rgba(0,0,0,0.5)]'
    setMarkerRing(el, true, false)
    hoverPin.current = new Marker({ element: el, anchor: 'center' }).setLngLat([hoverPt.lon, hoverPt.lat]).addTo(m)
    if (!m.getBounds().contains([hoverPt.lon, hoverPt.lat])) {
      m.easeTo({ center: [hoverPt.lon, hoverPt.lat], duration: 400 })
      panned.current = true
    }
  }, [props, hoverPt])

  return <div ref={box} className={className} />
}
