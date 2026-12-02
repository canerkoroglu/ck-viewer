import { t } from '@shared/i18n'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Download, Landmark, MapPin, Route, Search } from 'lucide-react'
import type { BBox, PlaceDTO } from '@shared/contract/geo'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { IconButton, Input } from '../../components/ui'
import type { MlMap } from './maplibre'
import { OnlineRows, useOnlineSearch } from './OnlineSearch'
import { openOfflineArea } from './OfflineAreaSheet'
import { openGeotagGpx } from './GeotagGpxSheet'

/**
 * Map view overlay (top right): place search that flies the map (offline GeoNames as you type, online results on
 * Enter when enabled — GEO-08), "Geotag from GPX…" (GEO-09) and "Download This Area for Offline Use" for the selected
 * area or the view (GEO-07).
 */
export function MapActions({ mapRef, area }: { mapRef: RefObject<MlMap | null>; area: BBox | null }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState<PlaceDTO[]>([])
  const online = useOnlineSearch()
  /** The delayed close after a blur (lets a result click land); focus coming back cancels it. */
  const closing = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!q.trim()) return
    let alive = true
    const timer = setTimeout(
      () =>
        void rpc('geo.search', { text: q, limit: 8 })
          .then((r) => alive && setResults(r))
          .catch(logged('map.placeSearch')),
      150
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])

  const fly = (lat: number, lon: number) => {
    mapRef.current?.flyTo({ center: [lon, lat], zoom: 12, duration: 1800, essential: true })
    setOpen(false)
  }

  const downloadArea = () => {
    const map = mapRef.current
    if (!map) return
    const b = map.getBounds()
    openOfflineArea({ bbox: area ?? { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, zoom: map.getZoom() })
  }

  return (
    <div className="absolute right-12 top-2.5 flex items-start gap-1.5">
      <div className="relative w-60">
        <Search size={13} className="absolute left-2 top-2 text-faint" />
        <Input
          aria-label={t('map.search.aria')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setOpen(true)
            online.reset()
            if (!e.target.value.trim()) setResults([])
          }}
          onFocus={() => {
            window.clearTimeout(closing.current)
            setOpen(true)
          }}
          onBlur={() => {
            closing.current = window.setTimeout(() => setOpen(false), 150)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
            else if (e.key === 'Enter') {
              if (results[0] && (!online.enabled || online.offline)) fly(results[0].lat, results[0].lon)
              else online.run(q)
            }
          }}
          placeholder={t('map.search.placeholder')}
          className="w-full bg-panel/95 pl-7 shadow"
        />
        {open && q.trim() && (
          <div className="absolute left-0 right-0 top-8 max-h-80 overflow-y-auto rounded-md border border-line bg-panel py-1 shadow-lg">
            {results.map((p) => (
              <button
                key={p.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => fly(p.lat, p.lon)}
                className="flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-elev"
              >
                {p.landmark ? <Landmark size={13} className="mt-0.5 shrink-0 text-muted" /> : <MapPin size={13} className="mt-0.5 shrink-0 text-muted" />}
                <span className="min-w-0">
                  <span className="block truncate text-[13px]">{p.name}</span>
                  <span className="block truncate text-[11px] text-faint">{[p.admin1, p.country].filter(Boolean).join(', ')}</span>
                </span>
              </button>
            ))}
            {!results.length && <div className="px-2 py-1.5 text-[12px] text-faint">{t('map.search.noOffline')}</div>}
            <OnlineRows search={online} text={q} onPick={(p) => fly(p.lat, p.lon)} />
          </div>
        )}
      </div>
      <IconButton label={t('map.menu.geotagGpx')} className="bg-panel/95 shadow" onClick={() => void openGeotagGpx('query')}>
        <Route size={14} />
      </IconButton>
      <IconButton label={t(area ? 'map.downloadSelected' : 'map.downloadView')} className="bg-panel/95 shadow" onClick={downloadArea}>
        <Download size={14} />
      </IconButton>
    </div>
  )
}
