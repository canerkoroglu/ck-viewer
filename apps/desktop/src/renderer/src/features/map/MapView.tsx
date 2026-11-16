import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { CloudOff, SquareDashed, X } from 'lucide-react'
import type { BBox } from '@shared/contract/geo'
import { isTypingTarget } from '../../lib/dom'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { undoAction } from '../../lib/actions'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { setHoverPhoto, useHover } from '../../lib/hover'
import { PHOTO_DRAG_TYPE, parsePhotoDrag } from '../../lib/photoDrag'
import { IconButton, cx } from '../../components/ui'
import { useMapSpec } from './state'
import { areaOf, bboxOf, focusOf, isTinyDrag, withArea, wrapLon, type DragRect } from './mapModel'
import { useFitCamera, useFocusPin, useLook, useMapLibre } from './useMapLibre'
import { useClusters, useMarkers } from './useMapLayer'
import { MapToolbar } from './MapToolbar'
import { AreaStrip } from './AreaStrip'
import { MapActions } from './MapActions'

/**
 * 3D globe map view (GEO-02, UI_UX §4.7): MapLibre globe projection with atmosphere, OpenFreeMap vector
 * basemap / EOX Sentinel-2 cloudless imagery / OSM raster through the ck://map proxy, optional 3D terrain and buildings.
 * Photo layer = Core-side Supercluster over the current query (source + filters + search): count circles,
 * thumbnail markers at high zoom. Shift-drag draws an area; the bottom strip (Shift+M) lists the photos in
 * view/area and the photos without location, which can be dragged onto the map to geotag them.
 * Hover sync (lib/hover.ts): a photo hovered in the grid / strip pulses its marker (or the cluster holding it);
 * hovering a marker publishes its representative photo, which the strip highlights and scrolls to.
 */

const SPLIT_KEY = 'ck.map.split'
const LIVE_KEY = 'ck.map.liveArea'

export function MapView() {
  const params = useApp((s) => s.nav.params)
  const { spec, specKey } = useMapSpec()
  const [look, setLook, offlineMode] = useLook()
  const box = useRef<HTMLDivElement>(null)
  const handle = useMapLibre(box, look, specKey)
  const { mapRef, ready, fallback } = handle
  // An area applied to the grid earlier (live or "Show in Grid") is the map's selected area again.
  const [area, setArea] = useState<BBox | null>(() => areaOf(useApp.getState().filters))
  const [live, setLive] = useState(() => localStorage.getItem(LIVE_KEY) !== '0')
  const filters = useApp((s) => s.filters)
  const [split, setSplit] = useState(() => localStorage.getItem(SPLIT_KEY) === '1')
  const [drag, setDrag] = useState<DragRect | null>(null)
  const [dropOver, setDropOver] = useState(false)
  const focus = useMemo(() => focusOf(params), [params])

  const clusters = useClusters(mapRef, ready, spec)
  const listArea = useCallback((bbox: BBox) => {
    setArea(bbox)
    setSplit(true)
  }, [])
  useMarkers(mapRef, clusters, listArea)
  useFitCamera(handle, clusters.data, specKey, focus)
  useFocusPin(handle, focus)

  // Don't leave a stale map/strip hover behind when the map closes.
  useEffect(
    () => () => {
      const o = useHover.getState().origin
      if (o === 'map' || o === 'strip') setHoverPhoto(null, null)
    },
    []
  )

  useEffect(() => localStorage.setItem(SPLIT_KEY, split ? '1' : '0'), [split])

  // Live area (GEO-02, default on): the grid query follows the selected area as it is drawn, moved or cleared.
  const wasLive = useRef(live)
  useEffect(() => {
    localStorage.setItem(LIVE_KEY, live ? '1' : '0')
    const turnedOff = wasLive.current && !live
    wasLive.current = live
    if (!live && !turnedOff) return
    const st = useApp.getState()
    const next = withArea(st.filters, live ? area : null)
    if (JSON.stringify(next) !== JSON.stringify(st.filters)) st.setFilters(next)
  }, [area, live])
  // The area filter was removed elsewhere (filter bar "Map area" chip, Clear filters): drop the drawn area too.
  // Adjusted during render on filter edits only, not on area/live changes.
  const [seenFilters, setSeenFilters] = useState(filters)
  if (filters !== seenFilters) {
    setSeenFilters(filters)
    if (live && !areaOf(filters)) setArea(null)
  }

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
  const onMouseDown = (e: ReactMouseEvent) => {
    const map = mapRef.current
    if (!map || !e.shiftKey || e.button !== 0 || !box.current) return
    e.preventDefault()
    e.stopPropagation()
    map.dragPan.disable()
    const r = box.current.getBoundingClientRect()
    const x0 = e.clientX - r.left
    const y0 = e.clientY - r.top
    let cur: DragRect = { x0, y0, x1: x0, y1: y0 }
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
      if (isTinyDrag(cur)) return
      const a = map.unproject([Math.min(cur.x0, cur.x1), Math.min(cur.y0, cur.y1)])
      const b = map.unproject([Math.max(cur.x0, cur.x1), Math.max(cur.y0, cur.y1)])
      listArea(bboxOf(a, b))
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
    const ids = parsePhotoDrag(raw)
    if (!ids.length) return
    const r = box.current.getBoundingClientRect()
    const ll = map.unproject([e.clientX - r.left, e.clientY - r.top])
    try {
      const res = await rpc('geo.setLocation', { selection: { include: ids }, lat: ll.lat, lon: wrapLon(ll.lng) })
      const where = res.place ? ` to ${res.place.name}, ${res.place.country}` : ''
      useApp.getState().toast(`Location of ${res.count === 1 ? '1 photo' : `${fmtCount(res.count)} photos`} set${where}`, 'success', {
        label: 'Undo',
        run: () => void undoAction()
      })
    } catch (err) {
      toastError(err, 'map.drop')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <MapToolbar data={clusters.data} look={look} setLook={setLook} split={split} onToggleSplit={() => setSplit(!split)} />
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
            const a = e.target instanceof Element ? e.target.closest('a') : null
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
            {offlineMode
              ? 'Offline mode — showing areas viewed before, downloaded areas and the built-in world map'
              : 'Map tiles unavailable — showing the built-in world map'}
          </div>
        )}
        {ready && <MapActions mapRef={mapRef} area={area} />}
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
      {split && (
        <AreaStrip
          area={area}
          viewport={clusters.viewport}
          spec={spec}
          rev={clusters.data}
          onClearArea={() => setArea(null)}
          live={live}
          onToggleLive={() => setLive(!live)}
        />
      )}
    </div>
  )
}
