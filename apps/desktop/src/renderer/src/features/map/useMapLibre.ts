import { t } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AttributionControl, Marker, NavigationControl, ScaleControl } from 'maplibre-gl'
import { logged } from '../../lib/report'
import { setSetting, useSettings } from '../settings/useSettings'
import { useLatest } from '../viewer/hooks'
import { MlMap } from './maplibre'
import { buildStyle, type BuiltStyle, type MapLook } from './style'
import type { Camera, Focus } from './mapModel'
import type { ClustersDTO } from '@shared/contract/geo'

/** MapLibre lifecycle of the map view: one map per mount, basemap switches, camera framing and the focus pin. */

/** Last camera per spec, so returning to the map does not re-fly. */
let lastCamera: Camera | null = null

const attributionFor = (built: BuiltStyle): AttributionControl =>
  new AttributionControl({ compact: true, customAttribution: [...built.attribution, t('map.attribution.places')] })

/** Basemap look from settings (the same object while unchanged), its setter and the offline switch. */
export function useLook(): [MapLook, (patch: Partial<MapLook>) => void, boolean] {
  const s = useSettings()
  const base = s?.['map.style'] ?? 'vector'
  const terrain = s?.['map.terrain'] ?? true
  const buildings = s?.['map.buildings3d'] ?? true
  const look = useMemo<MapLook>(() => ({ base, terrain, buildings }), [base, terrain, buildings])
  const set = (p: Partial<MapLook>) => {
    if (p.base !== undefined) void setSetting('map.style', p.base)
    if (p.terrain !== undefined) void setSetting('map.terrain', p.terrain)
    if (p.buildings !== undefined) void setSetting('map.buildings3d', p.buildings)
  }
  return [look, set, s?.['privacy.offline'] ?? false]
}

export interface MapHandle {
  mapRef: RefObject<MlMap | null>
  /** The style has loaded once. */
  ready: boolean
  /** The base style is the offline fallback. */
  fallback: boolean
  /** Spec key of the camera restored at creation (that spec is already framed until another one is). */
  restoredFor: RefObject<string | null>
}

/**
 * Create the map once per mount in `box` (camera restored when `specKey` matches the last visit; saved on unmount
 * under the then-current key) and apply later `look` changes to it.
 */
export function useMapLibre(box: RefObject<HTMLDivElement | null>, look: MapLook, specKey: string): MapHandle {
  const mapRef = useRef<MlMap | null>(null)
  const attrRef = useRef<AttributionControl | null>(null)
  const restoredFor = useRef<string | null>(null)
  const [ready, setReady] = useState(false)
  const [fallback, setFallback] = useState(false)
  const lookNow = useLatest(look)
  const keyNow = useLatest(specKey)

  useEffect(() => {
    let alive = true
    let map: MlMap | null = null
    let ro: ResizeObserver | null = null
    buildStyle(lookNow.current)
      .then((built) => {
        if (!alive || !box.current) return
        const key = keyNow.current
        const cam = lastCamera && lastCamera.key === key ? lastCamera : null
        const m = new MlMap({
          container: box.current,
          style: built.style,
          center: cam?.center ?? [12, 30],
          zoom: cam?.zoom ?? 1.4,
          bearing: cam?.bearing ?? 0,
          pitch: cam?.pitch ?? 0,
          maxPitch: 80,
          boxZoom: false,
          attributionControl: false,
          canvasContextAttributes: { antialias: true }
        })
        map = m
        if (cam) restoredFor.current = key
        mapRef.current = m
        m.addControl(new NavigationControl({ visualizePitch: true }), 'top-right')
        m.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left')
        attrRef.current = attributionFor(built)
        m.addControl(attrRef.current, 'bottom-right')
        // Tile errors (offline, uncached) are expected; the notice explains them.
        m.on('error', () => undefined)
        m.on('load', () => alive && setReady(true))
        setFallback(built.fallback)
        ro = new ResizeObserver(() => m.resize())
        ro.observe(box.current)
      })
      .catch(logged('map.create'))
    return () => {
      alive = false
      ro?.disconnect()
      if (map) {
        const c = map.getCenter()
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- latest-value ref (not a DOM node): the key current at unmount is wanted.
        lastCamera = { key: keyNow.current, center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }
        map.remove()
      }
      mapRef.current = null
    }
    // Stable refs only: one map for the view's lifetime.
  }, [box, lookNow, keyNow])

  // Style / terrain / buildings changes (the creation above used the look current at mount).
  const appliedLook = useRef(look)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || appliedLook.current === look) return
    appliedLook.current = look
    let alive = true
    buildStyle(look)
      .then((built) => {
        if (!alive) return
        map.setStyle(built.style, { diff: false })
        setFallback(built.fallback)
        if (attrRef.current) map.removeControl(attrRef.current)
        attrRef.current = attributionFor(built)
        map.addControl(attrRef.current, 'bottom-right')
      })
      .catch(logged('map.style'))
    return () => {
      alive = false
    }
  }, [look, ready])

  return { mapRef, ready, fallback, restoredFor }
}

/** Fly to the place/photo we came from, or frame the photos of a new spec (once per spec). */
export function useFitCamera({ mapRef, restoredFor }: MapHandle, data: ClustersDTO | null, specKey: string, focus: Focus | null): void {
  /** Spec key the camera was last framed for (fits only start once the map, and so any restore, exists). */
  const fittedFor = useRef<string | null>(null)
  /** Focus ("Show on Map") already flown to: a new focus flies even when the spec is restored or framed. */
  const flownTo = useRef<Focus | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (focus && focus !== flownTo.current) {
      flownTo.current = focus
      fittedFor.current = specKey
      map.flyTo({ center: [focus.lon, focus.lat], zoom: focus.zoom, pitch: 45, duration: 2400, essential: true })
      return
    }
    if (!data || (fittedFor.current ?? restoredFor.current) === specKey) return
    fittedFor.current = specKey
    if (focus) return
    const b = data.bounds
    if (!b) return
    if (b[2] - b[0] < 1e-4 && b[3] - b[1] < 1e-4) {
      map.flyTo({ center: [b[0], b[1]], zoom: 13, duration: 2200, essential: true })
      return
    }
    const cam = map.cameraForBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]]
      ],
      { padding: 80, maxZoom: 13 }
    )
    if (cam) map.flyTo({ ...cam, duration: 2200, essential: true })
  }, [mapRef, restoredFor, data, specKey, focus])
}

/** Focus pin for "Show on Map". */
export function useFocusPin({ mapRef, ready }: MapHandle, focus: Focus | null): void {
  const pin = useRef<Marker | null>(null)
  const lat = focus?.lat
  const lon = focus?.lon
  useEffect(() => {
    const map = mapRef.current
    pin.current?.remove()
    pin.current = null
    if (!map || !ready || lat === undefined || lon === undefined) return
    pin.current = new Marker({ color: '#ff375f' }).setLngLat([lon, lat]).addTo(map)
  }, [mapRef, ready, lat, lon])
}
