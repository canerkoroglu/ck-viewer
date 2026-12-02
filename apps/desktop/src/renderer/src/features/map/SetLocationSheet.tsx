import { useEffect, useState } from 'react'
import { Landmark, MapPin, Search } from 'lucide-react'
import { t } from '@shared/i18n'
import type { PlaceDTO } from '@shared/contract/geo'
import type { SelectionDTO } from '@shared/types'
import { rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { fmtCount } from '../../lib/format'
import { selectionDto, selectionCount, useApp } from '../../stores/app'
import { Button, HEADING, Input, Sheet, cx } from '../../components/ui'
import { MiniMap } from './MiniMap'
import { formatCoords, parseCoords } from './coords'
import { mountModal } from './state'
import { OnlineRows, useOnlineSearch } from './OnlineSearch'

/**
 * "Set location…" (GEO-06): click/drag on a map, type coordinates, or search places offline (GeoNames) — plus online
 * results on request when online place search is enabled (GEO-08).
 */

const placeLabel = (p: PlaceDTO) => [p.name, p.admin1, p.country].filter(Boolean).join(', ')

function SetLocationSheet({
  selection,
  count,
  initial,
  onClose
}: {
  selection: SelectionDTO
  count: number
  initial: { lat: number; lon: number } | null
  onClose: () => void
}) {
  const [pt, setPt] = useState(initial)
  const [coords, setCoords] = useState(initial ? `${initial.lat.toFixed(6)}, ${initial.lon.toFixed(6)}` : '')
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PlaceDTO[]>([])
  const [near, setNear] = useState<PlaceDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const online = useOnlineSearch()

  useEffect(() => {
    if (!q.trim()) return
    let alive = true
    const timer = setTimeout(
      () =>
        void rpc('geo.search', { text: q, limit: 12 })
          .then((r) => alive && setResults(r))
          .catch(logged('map.setLocation.search')),
      150
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])

  const ptLat = pt?.lat
  const ptLon = pt?.lon
  // `pt` only ever goes from null to a point, so there is no stale `near` to clear.
  useEffect(() => {
    if (ptLat === undefined || ptLon === undefined) return
    let alive = true
    void rpc('geo.reverse', { lat: ptLat, lon: ptLon })
      .then((p) => alive && setNear(p))
      .catch(logged('map.setLocation.reverse'))
    return () => {
      alive = false
    }
  }, [ptLat, ptLon])

  const pick = (lat: number, lon: number) => {
    setPt({ lat, lon })
    setCoords(`${lat.toFixed(6)}, ${lon.toFixed(6)}`)
  }
  const parsed = parseCoords(coords)
  const apply = async () => {
    if (!pt) return
    setBusy(true)
    try {
      const r = await rpc('geo.setLocation', { selection, lat: pt.lat, lon: pt.lon })
      useApp.getState().toast(t(r.place ? 'map.locationSetTo' : 'map.locationSet', { count: r.count, place: r.place?.name }), 'success', {
        label: t('common.undo'),
        run: () => void undoAction()
      })
      onClose()
    } catch (e) {
      toastError(e, 'map.setLocation')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      title={count > 1 ? t('map.setLocation.titleMany', { count: fmtCount(count) }) : t('map.setLocation.title')}
      onClose={onClose}
      width={760}
      footer={
        <>
          <div className="mr-auto self-center text-[12px] text-muted">
            {pt ? (
              <>
                {formatCoords(pt.lat, pt.lon)}
                {near && <span className="text-faint">{t('map.setLocation.near', { place: placeLabel(near) })}</span>}
              </>
            ) : (
              t('map.setLocation.prompt')
            )}
          </div>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!pt || busy} onClick={() => void apply()}>
            {t('map.setLocation.title')}
          </Button>
        </>
      }
    >
      <div className="flex h-[420px] gap-3">
        <div className="flex w-[250px] shrink-0 flex-col gap-2">
          <div id="ck-setloc-search" className={HEADING}>
            {t(online.enabled ? 'map.setLocation.searchPlaces' : 'map.setLocation.searchOffline')}
          </div>
          <div className="relative">
            <Search size={13} className="absolute left-2 top-2 text-faint" />
            <Input
              autoFocus
              aria-labelledby="ck-setloc-search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                online.reset()
                if (!e.target.value.trim()) setResults([])
              }}
              onKeyDown={(e) => e.key === 'Enter' && online.run(q)}
              placeholder={t('map.setLocation.cityPlaceholder')}
              className="w-full pl-7"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-line">
            {results.map((p) => (
              <button
                key={p.id}
                onClick={() => pick(p.lat, p.lon)}
                className={cx('flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-elev', near?.id === p.id && 'bg-accent/20')}
              >
                {p.landmark ? <Landmark size={13} className="mt-0.5 shrink-0 text-muted" /> : <MapPin size={13} className="mt-0.5 shrink-0 text-muted" />}
                <span className="min-w-0">
                  <span className="block truncate text-[13px]">{p.name}</span>
                  <span className="block truncate text-[11px] text-faint">{[p.admin1, p.country].filter(Boolean).join(', ')}</span>
                </span>
              </button>
            ))}
            {q.trim() && !results.length && <div className="p-3 text-[12px] text-faint">{t('map.search.noOffline')}</div>}
            <OnlineRows search={online} text={q} onPick={(p) => pick(p.lat, p.lon)} />
          </div>
          <div id="ck-setloc-coords" className={cx('mt-1', HEADING)}>
            {t('map.setLocation.coordinates')}
          </div>
          <Input
            aria-labelledby="ck-setloc-coords"
            value={coords}
            onChange={(e) => setCoords(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && parsed && pick(parsed.lat, parsed.lon)}
            onBlur={() => parsed && pick(parsed.lat, parsed.lon)}
            placeholder={t('map.setLocation.coordsPlaceholder')}
            className={cx('w-full', coords && !parsed && 'border-err')}
          />
          <p className="text-[11px] leading-snug text-faint">{t(online.enabled ? 'map.setLocation.helpOnline' : 'map.setLocation.help')}</p>
        </div>
        <MiniMap
          lat={pt?.lat ?? null}
          lon={pt?.lon ?? null}
          zoom={12}
          interactive
          onPick={pick}
          className="min-w-0 flex-1 overflow-hidden rounded-md border border-line"
        />
      </div>
    </Sheet>
  )
}

/** Open the picker for the current selection (or the focused photo). */
export function openSetLocation(initial: { lat: number; lon: number } | null = null): void {
  const st = useApp.getState()
  const selection = selectionDto(st)
  if (!selection) return st.toast(t('map.setLocation.selectFirst'), 'info')
  mountModal(SetLocationSheet, { selection, count: Math.max(1, selectionCount(st)), initial }, t('map.setLocation.title'))
}
