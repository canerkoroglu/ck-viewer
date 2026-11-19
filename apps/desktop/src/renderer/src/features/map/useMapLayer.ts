import { t } from '@shared/i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Marker } from 'maplibre-gl'
import type { BBox, ClustersDTO } from '@shared/contract/geo'
import type { QuerySpec } from '@shared/query'
import { onEvent, rpc } from '../../lib/rpc'
import { logged, reportError, toastError } from '../../lib/report'
import { setHoverPhoto } from '../../lib/hover'
import { useApp } from '../../stores/app'
import type { MlMap } from './maplibre'
import { markerFor, setMarkerRing, useHoverPoint, type ScreenMarker } from './hoverSync'
import { markerElement } from './markerElement'
import { THUMB_ZOOM, WORLD, markerClick, markerKey, viewBounds } from './mapModel'
import { openInViewer } from './state'

/** Photo layer of the map view: Core-side clusters for the visible area, their DOM markers and the hover ring. */

/** Surfaces whose hover the map highlights (its own marker hover only feeds the strip). */
const HOVER_FROM = ['grid', 'strip'] as const

export interface Clusters {
  data: ClustersDTO | null
  /** Zoom and query bbox `data` was fetched for. */
  zoom: number
  viewport: BBox
}

/** Clusters of `spec` in view: refetched on camera moves, spec changes and (debounced) library/geo changes. */
export function useClusters(mapRef: RefObject<MlMap | null>, ready: boolean, spec: QuerySpec): Clusters {
  const [state, setState] = useState<Clusters>({ data: null, zoom: 1.5, viewport: WORLD })
  const seq = useRef(0)
  const refresh = useCallback(() => {
    const map = mapRef.current
    if (!map) return
    const n = ++seq.current
    const b = map.getBounds()
    const bbox = viewBounds(map.getZoom(), { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() })
    const z = map.getZoom()
    rpc('geo.clusters', { spec, bbox, zoom: z })
      .then((r) => {
        if (n === seq.current) setState({ data: r, zoom: z, viewport: bbox })
      })
      // Only the latest request's failure is shown; superseded ones are just recorded.
      .catch((e) => (n === seq.current ? toastError(e, 'map.clusters') : reportError('map.clusters', e)))
  }, [mapRef, spec])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    let timer: number | undefined
    const later = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(refresh, 400)
    }
    map.on('moveend', refresh)
    refresh()
    const offs = [onEvent('geo.changed', later), onEvent('query.invalidated', later)]
    return () => {
      window.clearTimeout(timer)
      map.off('moveend', refresh)
      offs.forEach((o) => o())
    }
  }, [mapRef, ready, refresh])

  return state
}

/**
 * DOM markers for the clusters (they survive style switches and need no glyphs offline), reused across refreshes
 * by {@link markerKey}; a photo hovered in the grid / strip pulses its marker (or the cluster holding it).
 * `onListArea` (stable) shows an unexpandable cluster's photos in the strip.
 */
export function useMarkers(mapRef: RefObject<MlMap | null>, { data, zoom }: Clusters, onListArea: (bbox: BBox) => void): void {
  const markers = useRef(new Map<string, Marker>())

  useEffect(() => {
    const map = mapRef.current
    if (!map || !data) return
    const thumbs = zoom >= THUMB_ZOOM
    const next = new Map<string, Marker>()
    for (const item of data.items) {
      const key = markerKey(item, thumbs)
      const old = markers.current.get(key)
      if (old) {
        next.set(key, old)
        markers.current.delete(key)
        continue
      }
      const onClick = () => {
        const action = markerClick(item, map.getZoom())
        if (action.kind === 'expand') map.flyTo({ center: [item.lon, item.lat], zoom: action.zoom, duration: 900, essential: true })
        else if (action.kind === 'area') onListArea(action.bbox)
        else
          openInViewer(item.photoId)
            .then((ok) => !ok && useApp.getState().toast(t('map.notInView'), 'info'))
            .catch(logged('map.openPhoto'))
      }
      const onHover = (on: boolean) => setHoverPhoto(on ? item.photoId : null, 'map')
      next.set(key, new Marker({ element: markerElement(item, thumbs, onClick, onHover), anchor: 'center' }).setLngLat([item.lon, item.lat]).addTo(map))
    }
    for (const m of markers.current.values()) m.remove()
    markers.current = next
  }, [mapRef, data, zoom, onListArea])

  // The map (and its markers) is removed on unmount: never reuse those markers on a new map.
  useEffect(
    () => () => {
      markers.current = new Map()
    },
    []
  )

  const hoverPt = useHoverPoint(HOVER_FROM)
  const ringed = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (ringed.current) setMarkerRing(ringed.current, false, false)
    ringed.current = null
    if (!map || !hoverPt || !data) return
    const thumbs = zoom >= THUMB_ZOOM
    const screen: ScreenMarker<Marker>[] = []
    for (const item of data.items) {
      const m = markers.current.get(markerKey(item, thumbs))
      if (!m) continue
      const p = map.project([item.lon, item.lat])
      screen.push({ key: m, x: p.x, y: p.y, photoId: item.photoId })
    }
    const pt = map.project([hoverPt.lon, hoverPt.lat])
    const hit = markerFor(screen, { x: pt.x, y: pt.y, photoId: hoverPt.photoId })
    if (!hit) return
    ringed.current = hit.getElement()
    setMarkerRing(ringed.current, true, thumbs)
  }, [mapRef, hoverPt, data, zoom])
}
