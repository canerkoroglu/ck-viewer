import { useEffect, useRef, useState } from 'react'
import { AttributionControl, NavigationControl, type GeoJSONSource } from 'maplibre-gl'
import { logged } from '../../lib/report'
import { MlMap } from './maplibre'
import { buildStyle } from './style'

/** Mini map of the Geotag-from-GPX sheet: the loaded track lines and the matched photo positions (GEO-09). */

const TRACK = 'gpx-track'
const PHOTOS = 'gpx-photos'
const EMPTY = { type: 'FeatureCollection' as const, features: [] }

export function TrackMap({
  lines,
  bounds,
  points,
  className
}: {
  lines: [number, number][][]
  bounds: [number, number, number, number] | null
  points: { lat: number; lon: number }[]
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  /** Set once the style has loaded and both sources exist; the effects below fill them. */
  const [map, setMap] = useState<MlMap | null>(null)

  useEffect(() => {
    let alive = true
    let m: MlMap | null = null
    let ro: ResizeObserver | null = null
    buildStyle({ base: 'vector', terrain: false, buildings: false })
      .then((built) => {
        if (!alive || !box.current) return
        const created = new MlMap({ container: box.current, style: built.style, center: [12, 30], zoom: 1.2, attributionControl: false })
        m = created
        created.addControl(new AttributionControl({ compact: true, customAttribution: built.attribution }), 'bottom-right')
        created.addControl(new NavigationControl({ showCompass: false }), 'top-right')
        // Uncached tiles (offline) are expected: the map shows what it has.
        created.on('error', () => undefined)
        created.on('load', () => {
          if (!alive) return
          created.addSource(TRACK, { type: 'geojson', data: EMPTY })
          created.addSource(PHOTOS, { type: 'geojson', data: EMPTY })
          created.addLayer({ id: TRACK, type: 'line', source: TRACK, paint: { 'line-color': '#ff9f0a', 'line-width': 3, 'line-opacity': 0.9 } })
          created.addLayer({
            id: PHOTOS,
            type: 'circle',
            source: PHOTOS,
            paint: { 'circle-radius': 4, 'circle-color': '#0a84ff', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 }
          })
          setMap(created)
        })
        ro = new ResizeObserver(() => created.resize())
        ro.observe(box.current)
      })
      .catch(logged('gpx.trackMap'))
    return () => {
      alive = false
      ro?.disconnect()
      m?.remove()
    }
  }, [])

  useEffect(() => {
    if (!map) return
    ;(map.getSource(TRACK) as GeoJSONSource).setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiLineString', coordinates: lines }
    })
    if (bounds) map.fitBounds(bounds, { padding: 30, maxZoom: 15, duration: 400 })
  }, [map, lines, bounds])

  useEffect(() => {
    if (!map) return
    ;(map.getSource(PHOTOS) as GeoJSONSource).setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiPoint', coordinates: points.map((p) => [p.lon, p.lat]) }
    })
  }, [map, points])

  return <div ref={box} className={className} />
}
