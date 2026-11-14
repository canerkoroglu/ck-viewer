import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { AttributionControl, Marker, NavigationControl, ScaleControl } from 'maplibre-gl'
import { Building, CloudOff, Globe, ImageOff, LayoutGrid, Mountain, PanelBottom, SquareDashed, X } from 'lucide-react'
import type { AreaPhotosDTO, BBox, ClustersDTO, MapItemDTO } from '@shared/contract/geo'
import { and, type RuleNode } from '@shared/query'
import type { TileDTO } from '@shared/types'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { thumbHashUrl, thumbUrl } from '../../lib/thumb'
import { fmtCount, fmtTaken } from '../../lib/format'
import { undoAction } from '../../lib/actions'
import { isSelected, useApp } from '../../stores/app'
import { setHoverPhoto, useHover } from '../../lib/hover'
import { PHOTO_DRAG_TYPE } from '../../components/Grid'
import { Button, IconButton, Tabs, Toggle, cx } from '../../components/ui'
import { setSetting, useSettings } from '../settings/useSettings'
import { MlMap } from './maplibre'
import { buildStyle, type BaseStyle, type MapLook } from './style'
import { currentSpec, openInViewer, selectPhoto, sourceLabel } from './state'
import { markerFor, prefetchLocations, setMarkerRing, useHoverPoint, type ScreenMarker } from './hoverSync'

/**
 * 3D globe map view (GEO-02, UI_UX §4.7): MapLibre globe projection with atmosphere, OpenFreeMap vector
 * basemap / EOX Sentinel-2 cloudless imagery / OSM raster through the ck://map proxy, optional 3D terrain and buildings.
 * Photo layer = Core-side Supercluster over the current query (source + filters + search): count circles,
 * thumbnail markers at high zoom. Shift-drag draws an area; the bottom strip (Shift+M) lists the photos in
 * view/area and the photos without location, which can be dragged onto the map to geotag them.
 * Hover sync (lib/hover.ts): a photo hovered in the grid / strip pulses its marker (or the cluster holding it);
 * hovering a marker publishes its representative photo, which the strip highlights and scrolls to.
 */

const WORLD: BBox = { west: -180, south: -90, east: 180, north: 90 }
const THUMB_ZOOM = 11
const STRIP_LIMIT = 300
/** Surfaces whose hover the map highlights (its own marker hover only feeds the strip). */
const HOVER_FROM = ['grid', 'strip'] as const

interface Camera {
  key: string
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}
/** Last camera per spec, so returning to the map does not re-fly. */
let lastCamera: Camera | null = null

interface Focus {
  lat: number
  lon: number
  zoom: number
  photoId: number | null
}

function focusOf(params: Record<string, unknown> | undefined): Focus | null {
  const f = params?.focus
  if (!f || typeof f !== 'object' || !('lat' in f) || !('lon' in f) || typeof f.lat !== 'number' || typeof f.lon !== 'number') return null
  const zoom = 'zoom' in f && typeof f.zoom === 'number' ? f.zoom : 14
  const photoId = typeof params?.photoId === 'number' ? params.photoId : null
  return { lat: f.lat, lon: f.lon, zoom, photoId }
}

const abbreviate = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

function markerElement(item: MapItemDTO, thumbs: boolean, onClick: () => void, onHover: (on: boolean) => void): HTMLElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.title = item.count === 1 ? 'Open photo' : `${fmtCount(item.count)} photos`
  el.dataset.photo = String(item.photoId)
  el.addEventListener('mouseenter', () => onHover(true))
  el.addEventListener('mouseleave', () => onHover(false))
  el.addEventListener('click', (e) => {
    e.stopPropagation()
    onClick()
  })
  if (thumbs) {
    el.className =
      'relative block h-12 w-12 cursor-pointer overflow-visible rounded-md border-2 border-white bg-panel-2 shadow-[0_2px_8px_rgba(0,0,0,0.55)] transition-transform hover:z-10 hover:scale-110'
    const img = document.createElement('img')
    img.src = thumbUrl(item.photoId, 160, item.tv)
    img.alt = ''
    img.draggable = false
    img.className = 'h-full w-full rounded-[4px] object-cover'
    el.appendChild(img)
    if (item.count > 1) {
      const badge = document.createElement('span')
      badge.textContent = abbreviate(item.count)
      badge.className = 'absolute -right-2 -top-2 min-w-5 rounded-full bg-accent px-1 text-center text-[10px] font-semibold leading-5 text-white shadow'
      el.appendChild(badge)
    }
  } else {
    const size = item.count === 1 ? 12 : Math.round(24 + 9 * Math.log10(item.count))
    el.style.width = `${size}px`
    el.style.height = `${size}px`
    el.className = cx(
      'flex cursor-pointer items-center justify-center rounded-full border-2 border-white/90 bg-accent/85 text-[11px] font-semibold text-white shadow-[0_1px_6px_rgba(0,0,0,0.5)] transition-transform hover:scale-110',
      item.count === 1 && 'bg-accent'
    )
    if (item.count > 1) el.textContent = abbreviate(item.count)
  }
  return el
}

const boundsOfMap = (map: MlMap): BBox => {
  if (map.getZoom() < 2.5) return WORLD
  const b = map.getBounds()
  return { west: b.getWest(), south: Math.max(-90, b.getSouth()), east: b.getEast(), north: Math.min(90, b.getNorth()) }
}

function useLook(): [MapLook, (patch: Partial<MapLook>) => void, boolean] {
  const s = useSettings()
  const look: MapLook = { base: s?.['map.style'] ?? 'vector', terrain: s?.['map.terrain'] ?? true, buildings: s?.['map.buildings3d'] ?? true }
  const set = (p: Partial<MapLook>) => {
    if (p.base !== undefined) void setSetting('map.style', p.base)
    if (p.terrain !== undefined) void setSetting('map.terrain', p.terrain)
    if (p.buildings !== undefined) void setSetting('map.buildings3d', p.buildings)
  }
  return [look, set, s?.['privacy.offline'] ?? false]
}

export function MapView() {
  const nav = useApp((s) => s.nav)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const [look, setLook, offlineMode] = useLook()
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MlMap | null>(null)
  const attrRef = useRef<AttributionControl | null>(null)
  const markers = useRef(new Map<string, Marker>())
  const focusMarker = useRef<Marker | null>(null)
  const [ready, setReady] = useState(false)
  const [fallback, setFallback] = useState(false)
  const [data, setData] = useState<ClustersDTO | null>(null)
  const [zoom, setZoom] = useState(1.5)
  const [viewport, setViewport] = useState<BBox>(WORLD)
  const [area, setArea] = useState<BBox | null>(null)
  const [split, setSplit] = useState(() => localStorage.getItem('ck.map.split') === '1')
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [dropOver, setDropOver] = useState(false)
  const seq = useRef(0)
  const fittedFor = useRef<string | null>(null)
  const spec = currentSpec()
  const specKey = JSON.stringify(spec)
  const focus = focusOf(nav.params)
  const lookKey = `${look.base}|${look.terrain}|${look.buildings}`

  // Create the map once.
  useEffect(() => {
    let alive = true
    let map: MlMap | null = null
    let ro: ResizeObserver | null = null
    void buildStyle(look).then((built) => {
      if (!alive || !box.current) return
      const cam = lastCamera && lastCamera.key === specKey ? lastCamera : null
      map = new MlMap({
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
      if (cam) fittedFor.current = specKey
      mapRef.current = map
      map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right')
      map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left')
      attrRef.current = new AttributionControl({ compact: true, customAttribution: [...built.attribution, 'Places: GeoNames (CC BY 4.0)'] })
      map.addControl(attrRef.current, 'bottom-right')
      // Tile errors (offline, uncached) are expected; the notice explains them.
      map.on('error', () => undefined)
      map.on('load', () => alive && setReady(true))
      setFallback(built.fallback)
      ro = new ResizeObserver(() => map?.resize())
      ro.observe(box.current)
    })
    return () => {
      alive = false
      ro?.disconnect()
      if (map) {
        const c = map.getCenter()
        lastCamera = { key: specKey, center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }
        map.remove()
      }
      mapRef.current = null
      markers.current.clear()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Style / terrain / buildings changes.
  const appliedLook = useRef(lookKey)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || appliedLook.current === lookKey) return
    appliedLook.current = lookKey
    let alive = true
    void buildStyle(look).then((built) => {
      if (!alive) return
      map.setStyle(built.style, { diff: false })
      setFallback(built.fallback)
      if (attrRef.current) map.removeControl(attrRef.current)
      attrRef.current = new AttributionControl({ compact: true, customAttribution: [...built.attribution, 'Places: GeoNames (CC BY 4.0)'] })
      map.addControl(attrRef.current, 'bottom-right')
    })
    return () => {
      alive = false
    }
  }, [lookKey, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(() => {
    const map = mapRef.current
    if (!map) return
    const n = ++seq.current
    const bbox = boundsOfMap(map)
    const z = map.getZoom()
    void rpc('geo.clusters', { spec: currentSpec(), bbox, zoom: z })
      .then((r) => {
        if (n !== seq.current) return
        setZoom(z)
        setViewport(bbox)
        setData(r)
      })
      .catch((e) => n === seq.current && useApp.getState().toast(errMessage(e), 'error'))
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    let t: ReturnType<typeof setTimeout> | undefined
    const later = () => {
      clearTimeout(t)
      t = setTimeout(refresh, 400)
    }
    map.on('moveend', refresh)
    refresh()
    const offs = [onEvent('geo.changed', later), onEvent('query.invalidated', later)]
    return () => {
      clearTimeout(t)
      map.off('moveend', refresh)
      offs.forEach((o) => o())
    }
  }, [ready, refresh, specKey])

  // Fly to the place/photo we came from, or frame the photos of a new spec.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !data || fittedFor.current === specKey) return
    fittedFor.current = specKey
    if (focus) {
      map.flyTo({ center: [focus.lon, focus.lat], zoom: focus.zoom, pitch: 45, duration: 2400, essential: true })
      return
    }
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
  }, [data, specKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Focus pin for "Show on Map".
  useEffect(() => {
    const map = mapRef.current
    focusMarker.current?.remove()
    focusMarker.current = null
    if (!map || !ready || !focus) return
    focusMarker.current = new Marker({ color: '#ff375f' }).setLngLat([focus.lon, focus.lat]).addTo(map)
  }, [ready, focus?.lat, focus?.lon]) // eslint-disable-line react-hooks/exhaustive-deps

  // Markers (DOM, so they survive style switches and need no glyphs offline).
  useEffect(() => {
    const map = mapRef.current
    if (!map || !data) return
    const thumbs = zoom >= THUMB_ZOOM
    const next = new Map<string, Marker>()
    for (const item of data.items) {
      const key = `${thumbs ? 't' : 'c'}:${item.clusterId !== null ? `c${item.clusterId}:${item.count}` : `p${item.photoId}`}:${item.tv}`
      const old = markers.current.get(key)
      if (old) {
        next.set(key, old)
        markers.current.delete(key)
        continue
      }
      const onClick = () => {
        const z = map.getZoom()
        if (item.clusterId !== null && item.expandZoom !== null && item.expandZoom <= 19 && z < item.expandZoom) {
          map.flyTo({ center: [item.lon, item.lat], zoom: Math.min(19, item.expandZoom + 0.3), duration: 900, essential: true })
        } else if (item.count > 1) {
          const d = 0.0008
          setArea({ west: item.lon - d, south: item.lat - d, east: item.lon + d, north: item.lat + d })
          setSplit(true)
        } else {
          void openInViewer(item.photoId).then((ok) => !ok && useApp.getState().toast('This photo is not in the current view', 'info'))
        }
      }
      const onHover = (on: boolean) => setHoverPhoto(on ? item.photoId : null, 'map')
      next.set(key, new Marker({ element: markerElement(item, thumbs, onClick, onHover), anchor: 'center' }).setLngLat([item.lon, item.lat]).addTo(map))
    }
    for (const m of markers.current.values()) m.remove()
    markers.current = next
  }, [data, zoom])

  // Hover sync: pulse the marker (or cluster) of the photo hovered in the grid / strip.
  const hoverPt = useHoverPoint(HOVER_FROM)
  const ringed = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (ringed.current) setMarkerRing(ringed.current, false, false)
    ringed.current = null
    if (!map || !hoverPt) return
    const screen: ScreenMarker<Marker>[] = []
    for (const m of markers.current.values()) {
      const p = map.project(m.getLngLat())
      screen.push({ key: m, x: p.x, y: p.y, photoId: Number(m.getElement().dataset.photo) })
    }
    const t = map.project([hoverPt.lon, hoverPt.lat])
    const hit = markerFor(screen, { x: t.x, y: t.y, photoId: hoverPt.photoId })
    if (!hit) return
    ringed.current = hit.getElement()
    setMarkerRing(ringed.current, true, zoom >= THUMB_ZOOM)
  }, [hoverPt, data, zoom])
  // Don't leave a stale map/strip hover behind when the map closes.
  useEffect(
    () => () => {
      const o = useHover.getState().origin
      if (o === 'map' || o === 'strip') setHoverPhoto(null, null)
    },
    []
  )

  useEffect(() => localStorage.setItem('ck.map.split', split ? '1' : '0'), [split])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (useApp.getState().viewerOpen) return
      if (e.key === 'M' && e.shiftKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setSplit((v) => !v)
      } else if (e.key === 'Escape') setArea(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Shift-drag draws an area.
  const onMouseDown = (e: RMouseEvent) => {
    const map = mapRef.current
    if (!map || !e.shiftKey || e.button !== 0 || !box.current) return
    e.preventDefault()
    e.stopPropagation()
    map.dragPan.disable()
    const r = box.current.getBoundingClientRect()
    const x0 = e.clientX - r.left
    const y0 = e.clientY - r.top
    let cur = { x0, y0, x1: x0, y1: y0 }
    setDrag(cur)
    const move = (ev: MouseEvent) => {
      cur = { x0, y0, x1: ev.clientX - r.left, y1: ev.clientY - r.top }
      setDrag(cur)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      map.dragPan.enable()
      setDrag(null)
      if (Math.abs(cur.x1 - cur.x0) < 6 || Math.abs(cur.y1 - cur.y0) < 6) return
      const a = map.unproject([Math.min(cur.x0, cur.x1), Math.min(cur.y0, cur.y1)])
      const b = map.unproject([Math.max(cur.x0, cur.x1), Math.max(cur.y0, cur.y1)])
      setArea({ west: Math.min(a.lng, b.lng), east: Math.max(a.lng, b.lng), south: Math.min(a.lat, b.lat), north: Math.max(a.lat, b.lat) })
      setSplit(true)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // Drop photos (grid, strip) onto the map to set their location.
  const onDrop = async (e: DragEvent) => {
    setDropOver(false)
    const raw = e.dataTransfer.getData(PHOTO_DRAG_TYPE)
    const map = mapRef.current
    if (!raw || !map || !box.current) return
    e.preventDefault()
    const ids = (JSON.parse(raw) as unknown[]).filter((x): x is number => typeof x === 'number')
    if (!ids.length) return
    const r = box.current.getBoundingClientRect()
    const ll = map.unproject([e.clientX - r.left, e.clientY - r.top])
    try {
      const res = await rpc('geo.setLocation', { selection: { include: ids }, lat: ll.lat, lon: ((((ll.lng + 180) % 360) + 360) % 360) - 180 })
      const where = res.place ? ` to ${res.place.name}, ${res.place.country}` : ''
      useApp
        .getState()
        .toast(`Location of ${res.count === 1 ? '1 photo' : `${fmtCount(res.count)} photos`} set${where}`, 'success', {
          label: 'Undo',
          run: () => void undoAction()
        })
    } catch (err) {
      useApp.getState().toast(errMessage(err), 'error')
    }
  }

  const showAll = () => useApp.getState().go({ view: 'map', source: { kind: 'builtin', key: 'all' }, label: 'Map' })
  const filtered = !(nav.source.kind === 'builtin' && nav.source.key === 'all') || !!filters || !!search.trim()

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <Globe size={15} className="text-muted" />
        <div className="min-w-0 truncate text-[13px] font-medium">{filtered ? (nav.label === 'Map' ? sourceLabel() : nav.label) : 'All Photos'}</div>
        {filtered && (
          <button
            onClick={showAll}
            className="flex items-center gap-1 rounded bg-elev px-1.5 text-[11px] text-muted hover:text-fg"
            title="Show all photos on the map"
          >
            {filters || search.trim() ? 'filtered' : 'source'} <X size={11} />
          </button>
        )}
        <div className="tabular text-[12px] text-faint">
          {data ? `${fmtCount(data.total)} on map${data.noGps ? ` · ${fmtCount(data.noGps)} without location` : ''}` : ''}
        </div>
        <div className="flex-1" />
        <Tabs<BaseStyle>
          value={look.base}
          onChange={(base) => setLook({ base })}
          tabs={[
            { id: 'vector', label: 'Map' },
            { id: 'satellite', label: 'Satellite' },
            { id: 'raster', label: 'OSM' }
          ]}
        />
        <label className="flex items-center gap-1.5 text-[12px] text-muted" title="3D terrain">
          <Mountain size={13} />
          <Toggle checked={look.terrain} onChange={(terrain) => setLook({ terrain })} label="3D terrain" />
        </label>
        <label className="flex items-center gap-1.5 text-[12px] text-muted" title="3D buildings">
          <Building size={13} />
          <Toggle checked={look.buildings} onChange={(buildings) => setLook({ buildings })} label="3D buildings" />
        </label>
        <IconButton label="Photos in this area (Shift+M)" active={split} onClick={() => setSplit(!split)}>
          <PanelBottom size={15} />
        </IconButton>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          // h-full, not absolute: maplibre's `.maplibregl-map { position: relative }` would override `absolute inset-0`.
          className={cx('h-full w-full', dropOver && 'ring-4 ring-inset ring-accent')}
          onMouseDownCapture={onMouseDown}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(PHOTO_DRAG_TYPE)) {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'link'
              setDropOver(true)
            }
          }}
          onDragLeave={() => setDropOver(false)}
          onDrop={(e) => void onDrop(e)}
          onClickCapture={(e) => {
            const a = (e.target as HTMLElement).closest('a')
            if (a?.href && a.closest('.maplibregl-ctrl-attrib')) {
              e.preventDefault()
              void native('shell.openExternal', { url: a.href })
            }
          }}
        />
        {drag && (
          <div
            className="pointer-events-none absolute border-2 border-dashed border-accent bg-accent/15"
            style={{
              left: Math.min(drag.x0, drag.x1),
              top: Math.min(drag.y0, drag.y1),
              width: Math.abs(drag.x1 - drag.x0),
              height: Math.abs(drag.y1 - drag.y0)
            }}
          />
        )}
        {(offlineMode || fallback) && (
          <div className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-[12px] text-white shadow">
            <CloudOff size={13} />
            {offlineMode ? 'Offline mode — only map areas viewed before are shown' : 'Map tiles unavailable — showing the cached world map'}
          </div>
        )}
        {area && (
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-panel/90 px-2 py-1 text-[12px] shadow">
            <SquareDashed size={13} className="text-accent" /> Area selected
            <IconButton label="Clear area (Esc)" className="h-5 w-5" onClick={() => setArea(null)}>
              <X size={12} />
            </IconButton>
          </div>
        )}
        {!area && !drag && ready && (
          <div className="pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 rounded bg-black/50 px-2 py-0.5 text-[11px] text-white/80">
            Shift-drag to select an area · drop photos to set their location
          </div>
        )}
      </div>
      {split && <AreaStrip area={area} viewport={viewport} specKey={specKey} rev={data} onClearArea={() => setArea(null)} />}
    </div>
  )
}

/** Bottom strip: photos in view/area, and photos without location (drag onto the map). */
function AreaStrip({
  area,
  viewport,
  specKey,
  rev,
  onClearArea
}: {
  area: BBox | null
  viewport: BBox
  specKey: string
  rev: ClustersDTO | null
  onClearArea: () => void
}) {
  const [tab, setTab] = useState<'area' | 'nogps'>('area')
  const [res, setRes] = useState<AreaPhotosDTO | null>(null)
  const bbox = area ?? viewport
  const bboxKey = JSON.stringify(bbox)
  useEffect(() => {
    let alive = true
    const spec = currentSpec()
    const p = tab === 'area' ? rpc('geo.areaPhotos', { spec, bbox, limit: STRIP_LIMIT }) : rpc('geo.noLocation', { spec, limit: STRIP_LIMIT })
    void p
      .then((r) => {
        if (!alive) return
        setRes(r)
        // Hovering strip tiles then finds their markers without a lookup each.
        if (tab === 'area') void prefetchLocations(r.tiles.map((x) => x.id)).catch(() => undefined)
      })
      .catch(() => alive && setRes(null))
    return () => {
      alive = false
    }
  }, [tab, bboxKey, specKey, rev]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Hand the same query to the grid, narrowed by a bbox / no-location rule (filters stay editable there). */
  const showInGrid = () => {
    const spec = currentSpec()
    const st = useApp.getState()
    const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180
    const rule: RuleNode =
      tab === 'nogps'
        ? { field: 'has_gps', cmp: '=', value: false }
        : bbox.east - bbox.west >= 360
          ? { field: 'has_gps', cmp: '=', value: true }
          : { field: 'bbox', cmp: 'in', value: [bbox.south, wrap(bbox.west), bbox.north, wrap(bbox.east)] }
    st.go({ view: 'browse', source: spec.source, label: tab === 'area' ? (area ? 'Map area' : 'Photos in this area') : 'Without location' })
    st.setFilters(spec.rules ? and(spec.rules, rule) : rule)
    st.setSearch(spec.text ?? '')
  }

  return (
    <div className="flex h-[188px] shrink-0 flex-col border-t border-line bg-panel">
      <div className="flex h-8 shrink-0 items-center gap-2 px-3">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'area', label: `${area ? 'In area' : 'In view'}${tab === 'area' && res ? ` (${fmtCount(res.total)})` : ''}` },
            { id: 'nogps', label: `No location${tab === 'nogps' && res ? ` (${fmtCount(res.total)})` : ''}` }
          ]}
        />
        {tab === 'nogps' && <span className="text-[11px] text-faint">Drag photos onto the map to set their location</span>}
        <div className="flex-1" />
        {area && tab === 'area' && (
          <Button size="sm" variant="ghost" onClick={onClearArea}>
            Clear area
          </Button>
        )}
        <Button size="sm" onClick={showInGrid} disabled={!res?.total}>
          <LayoutGrid size={12} /> Show in Grid
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 gap-1.5 overflow-x-auto overflow-y-hidden px-3 pb-2">
        {res?.tiles.map((t) => (
          <StripTile key={t.id} t={t} />
        ))}
        {res && !res.tiles.length && (
          <div className="flex w-full items-center justify-center gap-2 text-[12px] text-faint">
            <ImageOff size={14} /> {tab === 'area' ? 'No geotagged photos here' : 'Every photo has a location'}
          </div>
        )}
        {res && res.total > res.tiles.length && (
          <button onClick={showInGrid} className="flex w-28 shrink-0 items-center justify-center rounded bg-elev text-[12px] text-muted hover:text-fg">
            +{fmtCount(res.total - res.tiles.length)} more
          </button>
        )}
      </div>
    </div>
  )
}

function StripTile({ t }: { t: TileDTO }) {
  const selected = useApp((s) => isSelected(s.sel, t.id))
  // Highlighted when the same photo is hovered on the map (its marker) or in the grid.
  const hovered = useHover((s) => s.photoId === t.id && s.origin !== 'strip')
  const ref = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(false)
  const ph = thumbHashUrl(t.th)
  useEffect(() => {
    if (hovered) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [hovered])
  return (
    <div
      ref={ref}
      draggable
      title={`${t.name} · ${fmtTaken(t.taken, false)}`}
      onDragStart={(e) => {
        const s = useApp.getState().sel
        const ids = !s.all && s.ids.has(t.id) ? [...s.ids] : [t.id]
        e.dataTransfer.setData(PHOTO_DRAG_TYPE, JSON.stringify(ids))
        e.dataTransfer.effectAllowed = 'copyLink'
      }}
      onMouseEnter={() => setHoverPhoto(t.id, 'strip')}
      onMouseLeave={() => setHoverPhoto(null, 'strip')}
      onClick={(e) => void selectPhoto(t.id, e.metaKey || e.ctrlKey)}
      onDoubleClick={() => void openInViewer(t.id)}
      className={cx('relative h-full w-[132px] shrink-0 overflow-hidden rounded-[3px] bg-panel-2', selected && 'ring-2 ring-accent')}
    >
      {ph && !loaded && <img src={ph} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />}
      <img
        src={thumbUrl(t.id, 320, t.tv)}
        alt=""
        loading="lazy"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className={cx('absolute inset-0 h-full w-full object-cover transition-opacity', loaded ? 'opacity-100' : 'opacity-0')}
      />
      {hovered && <span className="pointer-events-none absolute inset-0 rounded-[3px] border-[3px] border-warn" />}
    </div>
  )
}
