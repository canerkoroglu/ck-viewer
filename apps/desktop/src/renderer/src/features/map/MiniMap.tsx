import { useEffect, useRef } from 'react'
import { AttributionControl, Marker, NavigationControl } from 'maplibre-gl'
import { MlMap } from './maplibre'
import { buildStyle } from './style'
import { setMarkerRing, useHoverPoint } from './hoverSync'

const HOVER_FROM = ['grid', 'strip', 'map'] as const
const NO_HOVER = [] as const

/**
 * Small map for the inspector (static) and the location picker (click/drag to pick). With `hoverSync`, a photo
 * hovered in the grid / map strip shows as a pulsing dot (the map pans to it when it is out of view, and back after).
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
  const pick = useRef(onPick)
  pick.current = onPick
  const hoverPt = useHoverPoint(hoverSync ? HOVER_FROM : NO_HOVER)

  useEffect(() => {
    let alive = true
    let ro: ResizeObserver | null = null
    void buildStyle({ base: 'vector', terrain: false, buildings: false }).then((built) => {
      if (!alive || !box.current) return
      const m = new MlMap({
        container: box.current,
        style: built.style,
        center: lon !== null && lat !== null ? [lon, lat] : [12, 30],
        zoom: lat !== null ? zoom : 1.2,
        interactive,
        attributionControl: false
      })
      m.addControl(new AttributionControl({ compact: true, customAttribution: built.attribution }), 'bottom-right')
      if (interactive) m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
      m.on('error', () => undefined)
      m.on('click', (e) => pick.current?.(e.lngLat.lat, e.lngLat.wrap().lng))
      map.current = m
      ro = new ResizeObserver(() => m.resize())
      ro.observe(box.current)
      place(lat, lon, false)
    })
    return () => {
      alive = false
      ro?.disconnect()
      map.current?.remove()
      map.current = null
      pin.current = null
      hoverPin.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function place(la: number | null, lo: number | null, move: boolean) {
    const m = map.current
    if (!m) return
    if (la === null || lo === null) {
      pin.current?.remove()
      pin.current = null
      return
    }
    if (!pin.current) {
      pin.current = new Marker({ color: '#0a84ff', draggable: interactive }).setLngLat([lo, la]).addTo(m)
      pin.current.on('dragend', () => {
        const ll = pin.current?.getLngLat()
        if (ll) pick.current?.(ll.lat, ll.wrap().lng)
      })
    } else pin.current.setLngLat([lo, la])
    if (move) m.easeTo({ center: [lo, la], zoom: Math.max(m.getZoom(), interactive ? 10 : zoom), duration: 600 })
  }

  useEffect(() => place(lat, lon, true), [lat, lon]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current
    hoverPin.current?.remove()
    hoverPin.current = null
    if (!m) return
    if (!hoverPt) {
      if (panned.current && lat !== null && lon !== null) m.easeTo({ center: [lon, lat], duration: 400 })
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
  }, [hoverPt]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={box} className={className} />
}
