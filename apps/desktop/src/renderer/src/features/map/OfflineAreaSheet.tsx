import { useEffect, useState } from 'react'
import { CloudOff, Download } from 'lucide-react'
import { t } from '@shared/i18n'
import { PACK_MAX_ZOOM, type BBox, type MapPackBase, type MapPackEstimateDTO } from '@shared/contract/geo'
import { rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes, fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, HEADING, Input, Tabs, Toggle, Sheet, cx } from '../../components/ui'
import { useSettings } from '../settings/useSettings'
import { mountModal } from './state'

/**
 * "Download This Area for Offline Use" (GEO-07): an area (current map view / selected area, or a radius around a
 * place) and zoom range become an offline map pack — size estimate first, download through the NetGateway with
 * progress in the job center, pinned outside the tile cache.
 */

const RADII = [5, 10, 25, 50, 100, 250]

/** Box of `km` around a point (longitude span widened by latitude). */
export function radiusBox(lat: number, lon: number, km: number): BBox {
  const dLat = km / 111.32
  const dLon = km / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)))
  return { west: lon - dLon, south: Math.max(-85, lat - dLat), east: lon + dLon, north: Math.min(85, lat + dLat) }
}

interface Props {
  /** Fixed area (map view / selection); otherwise `center` + a radius picker. */
  bbox?: BBox
  center?: { lat: number; lon: number }
  name?: string
  /** Zoom the area was viewed at: the default range starts a little above it. */
  zoom?: number
}

function OfflineAreaSheet({ bbox, center, name: initialName, zoom = 8, onClose }: Props & { onClose: () => void }) {
  const s = useSettings()
  const offline = s?.['privacy.offline'] ?? false
  const [name, setName] = useState(initialName ?? '')
  const [radius, setRadius] = useState(25)
  const [minZoom, setMinZoom] = useState(Math.max(0, Math.min(PACK_MAX_ZOOM, Math.floor(zoom) - 2)))
  const [maxZoom, setMaxZoom] = useState(Math.max(0, Math.min(PACK_MAX_ZOOM, Math.floor(zoom) + 5)))
  const [base, setBase] = useState<MapPackBase>(s?.['map.style'] === 'satellite' ? 'satellite' : 'vector')
  const [terrain, setTerrain] = useState(s?.['map.terrain'] ?? false)
  const [buildings, setBuildings] = useState(s?.['map.buildings3d'] ?? false)
  const [est, setEst] = useState<MapPackEstimateDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const area = bbox ?? (center ? radiusBox(center.lat, center.lon, radius) : null)
  // Effects depend on the area by value.
  const areaKey = area ? JSON.stringify(area) : null
  const midLat = area ? (area.north + area.south) / 2 : null
  const midLon = area ? Math.max(-180, Math.min(180, (area.west + area.east) / 2)) : null

  // Default name: the nearest offline place of the area's centre (kept once set or typed).
  useEffect(() => {
    if (initialName || midLat === null || midLon === null) return
    let alive = true
    void rpc('geo.reverse', { lat: midLat, lon: midLon })
      .then((p) => alive && p && setName((n) => n || `${p.name}, ${p.country}`))
      .catch(logged('map.offlineArea.name'))
    return () => {
      alive = false
    }
  }, [initialName, midLat, midLon])

  useEffect(() => {
    if (!areaKey || minZoom > maxZoom) return
    const box = JSON.parse(areaKey) as BBox
    let alive = true
    const timer = setTimeout(
      () =>
        void rpc('geo.packs.estimate', { bbox: box, minZoom, maxZoom, base, terrain, buildings })
          .then((r) => alive && setEst(r))
          .catch(logged('map.offlineArea.estimate')),
      150
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [areaKey, minZoom, maxZoom, base, terrain, buildings])

  const tooLarge = !!est && est.items > est.maxItems
  const download = async () => {
    if (!area) return
    setBusy(true)
    try {
      await rpc('geo.packs.download', { name: name.trim() || t('map.offlineArea.defaultName'), bbox: area, minZoom, maxZoom, base, terrain, buildings })
      useApp.getState().toast(t('map.offlineArea.downloading'), 'info')
      onClose()
    } catch (e) {
      toastError(e, 'map.offlineArea.download')
    } finally {
      setBusy(false)
    }
  }

  const zoomInput = (value: number, set: (v: number) => void, label: string) => (
    <Input
      type="number"
      aria-label={label}
      min={0}
      max={PACK_MAX_ZOOM}
      value={value}
      onChange={(e) => {
        const n = Math.round(Number(e.target.value))
        if (Number.isFinite(n)) set(Math.max(0, Math.min(PACK_MAX_ZOOM, n)))
      }}
      className="w-16 text-right"
    />
  )

  return (
    <Sheet
      title={t('map.offlineArea.title')}
      onClose={onClose}
      width={480}
      footer={
        <>
          <div className="mr-auto self-center text-[12px] text-muted">
            {offline ? (
              <span className="flex items-center gap-1.5 text-warn">
                <CloudOff size={13} /> {t('map.offlineArea.offlineOn')}
              </span>
            ) : est ? (
              <span className={cx(tooLarge && 'text-err')}>
                {tooLarge ? t('map.offlineArea.tooLarge') : t('map.offlineArea.estimate', { size: fmtBytes(est.bytes), count: fmtCount(est.items) })}
              </span>
            ) : null}
          </div>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={offline || busy || !area || !est || tooLarge || minZoom > maxZoom} onClick={() => void download()}>
            <Download size={13} /> {t('map.offlineArea.download')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className={HEADING}>{t('map.offlineArea.name')}</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('map.offlineArea.defaultName')} maxLength={120} />
        </label>
        {center && !bbox && (
          <div className="flex flex-col gap-1">
            <span className={HEADING}>{t('map.offlineArea.area')}</span>
            <Tabs<string>
              value={String(radius)}
              onChange={(v) => setRadius(Number(v))}
              tabs={RADII.map((r) => ({ id: String(r), label: t('map.offlineArea.radius', { km: r }) }))}
            />
          </div>
        )}
        <div className="flex flex-col gap-1">
          <span className={HEADING}>{t('map.offlineArea.map')}</span>
          <Tabs<MapPackBase>
            value={base}
            onChange={setBase}
            tabs={[
              { id: 'vector', label: t('map.label.map') },
              { id: 'satellite', label: t('map.toolbar.satellite') }
            ]}
          />
          <span className="text-[11px] text-faint">{t('map.offlineArea.osmNote')}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={HEADING}>{t('map.offlineArea.zoom')}</span>
          {zoomInput(minZoom, setMinZoom, t('map.offlineArea.lowest'))}
          <span className="text-muted">{t('map.offlineArea.to')}</span>
          {zoomInput(maxZoom, setMaxZoom, t('map.offlineArea.highest'))}
          <span className="text-[11px] text-faint">{t('map.offlineArea.zoomHint', { max: PACK_MAX_ZOOM })}</span>
        </div>
        <label className="flex items-center gap-2">
          <Toggle checked={terrain} onChange={setTerrain} label={t('map.offlineArea.terrain')} />
          <span>{t('map.offlineArea.terrain')}</span>
        </label>
        {base === 'satellite' && (
          <label className="flex items-center gap-2">
            <Toggle checked={buildings} onChange={setBuildings} label={t('map.offlineArea.buildings')} />
            <span>{t('map.offlineArea.buildings')}</span>
          </label>
        )}
        <p className="text-[11px] leading-snug text-faint">{t('map.offlineArea.keep')}</p>
      </div>
    </Sheet>
  )
}

export function openOfflineArea(props: Props): void {
  mountModal(OfflineAreaSheet, props, t('map.label.downloadArea'))
}
