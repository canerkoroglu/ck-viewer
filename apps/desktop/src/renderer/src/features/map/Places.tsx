import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Globe, LocateFixed, MapPin, MapPinOff, RotateCcw } from 'lucide-react'
import { t, type MessageKey } from '@shared/i18n'
import type { PlaceTreeCountry } from '@shared/contract/geo'
import type { Source } from '@shared/query'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp, selectionDto } from '../../stores/app'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { Button, Row, Section } from '../../components/ui'
import type { InspectorProps } from '../types'
import { MiniMap } from './lazy'
import { formatCoords } from './coords'
import { openSetLocation } from './SetLocationSheet'
import { placeLine } from '../../lib/place'

/** Places tree data (shared by the sidebar and search suggestions), refreshed on geo/library changes. */
let placesCache: PlaceTreeCountry[] = []
export const cachedPlaces = (): PlaceTreeCountry[] => placesCache

export function usePlaces(): PlaceTreeCountry[] {
  const [tree, setTree] = useState<PlaceTreeCountry[]>(placesCache)
  const load = useCallback(
    () =>
      void rpc('geo.places', {})
        .then((next) => {
          placesCache = next
          setTree(next)
        })
        .catch(logged('places.tree')),
    []
  )
  useEffect(() => {
    load()
    const offs = [onEvent('geo.changed', load), onEvent('library.changed', load), window.ck.on('core.reconnected', load)]
    return () => offs.forEach((o) => o())
  }, [load])
  return tree
}

type PlaceSource = Extract<Source, { kind: 'place' }>

/** A place row: click browses it, context menu flies the map there. */
function PlaceItem({
  label,
  count,
  depth,
  source,
  expander,
  icon
}: {
  label: string
  count: number
  depth: number
  source: PlaceSource
  expander?: { open: boolean; toggle: () => void } | null
  icon?: ReactNode
}) {
  const menu = async () => {
    const r = await native('menu.popup', { items: [{ id: 'map', label: t('map.showOnMap') }] })
    if (r === 'map') useApp.getState().go({ view: 'map', source, label })
  }
  return (
    <SidebarItem
      icon={icon}
      tint="green"
      label={label}
      count={count}
      depth={depth}
      source={source}
      expander={expander}
      onContextMenu={() => void menu().catch(logged('places.menu'))}
    />
  )
}

function CountryNode({ c }: { c: PlaceTreeCountry }) {
  const [open, setOpen] = useState(false)
  // A single region (city states, small countries) is skipped: Country → City.
  const flat = c.regions.length === 1
  return (
    <>
      <PlaceItem
        icon={<MapPin size={14} />}
        label={c.name}
        count={c.count}
        depth={0}
        source={{ kind: 'place', cc: c.cc }}
        expander={{ open, toggle: () => setOpen(!open) }}
      />
      {open &&
        (flat
          ? c.regions[0].cities.map((ci) => (
              <PlaceItem
                key={ci.city}
                label={ci.city}
                count={ci.count}
                depth={1}
                source={{ kind: 'place', cc: c.cc, ...(c.regions[0].admin1 ? { admin1: c.regions[0].admin1 } : {}), city: ci.city }}
              />
            ))
          : c.regions.map((r) => <RegionNode key={r.admin1 ?? ''} cc={c.cc} r={r} />))}
    </>
  )
}

function RegionNode({ cc, r }: { cc: string; r: PlaceTreeCountry['regions'][number] }) {
  const [open, setOpen] = useState(false)
  const admin1 = r.admin1
  if (!admin1)
    return (
      <>
        {r.cities.map((ci) => (
          <PlaceItem key={ci.city} label={ci.city} count={ci.count} depth={1} source={{ kind: 'place', cc, city: ci.city }} />
        ))}
      </>
    )
  return (
    <>
      <PlaceItem
        label={admin1}
        count={r.count}
        depth={1}
        source={{ kind: 'place', cc, admin1 }}
        expander={r.cities.length ? { open, toggle: () => setOpen(!open) } : null}
      />
      {open &&
        r.cities.map((ci) => <PlaceItem key={ci.city} label={ci.city} count={ci.count} depth={2} source={{ kind: 'place', cc, admin1, city: ci.city }} />)}
    </>
  )
}

export function PlacesSection() {
  const tree = usePlaces()
  return (
    <SidebarSection title={t('map.places.title')}>
      <SidebarItem icon={<Globe size={14} />} tint="teal" label={t('map.label.map')} view="map" />
      {tree.map((c) => (
        <CountryNode key={c.cc} c={c} />
      ))}
    </SidebarSection>
  )
}

const SOURCE_LABEL: Partial<Record<string, MessageKey>> = {
  exif: 'map.places.camera',
  xmp: 'map.places.xmp',
  manual: 'map.places.manual',
  gpx: 'map.places.gpx',
  inferred: 'map.places.inferred'
}
const locationSourceLabel = (source: string): string => {
  const key = SOURCE_LABEL[source]
  return key ? t(key) : source
}

/** Remove the location of the selection (success toast with Undo; failures toast). */
export async function removeLocation(): Promise<void> {
  const sel = selectionDto()
  if (!sel) return
  try {
    const n = await rpc('geo.clearLocation', { selection: sel })
    if (n)
      useApp.getState().toast(n === 1 ? t('map.places.removed') : t('map.places.removedFrom', { count: String(n) }), 'success', {
        label: t('common.undo'),
        run: () => void undoAction()
      })
  } catch (e) {
    toastError(e, 'map.clearLocation')
  }
}

/** Inspector "Location" panel (order 50): mini-map, place, coordinates, edit actions. */
export function LocationPanel({ detail, count }: InspectorProps) {
  if (!detail) return null
  const loc = count > 1 ? null : detail.location
  const revert = async () => {
    const sel = selectionDto()
    if (!sel) return
    const n = await rpc('geo.revertLocation', { selection: sel })
    useApp
      .getState()
      .toast(
        n ? t('map.places.restored') : t('map.places.noRestore'),
        n ? 'success' : 'info',
        n ? { label: t('common.undo'), run: () => void undoAction() } : undefined
      )
  }
  const showOnMap = () => {
    if (!loc) return
    useApp.getState().go({ view: 'map', label: t('map.label.map'), params: { focus: { lat: loc.lat, lon: loc.lon, zoom: 15 }, photoId: detail.id } })
  }
  const place = placeLine(loc)
  return (
    <Section title={count > 1 ? t('map.places.locationSelected', { count: String(count) }) : t('map.places.location')}>
      {loc && (
        <>
          <button onClick={showOnMap} className="mb-2 block w-full overflow-hidden rounded-md border border-line" title={t('map.showOnMap')}>
            <MiniMap lat={loc.lat} lon={loc.lon} zoom={11} hoverSync className="pointer-events-none h-36 w-full" />
          </button>
          {place && <div className="mb-1 truncate text-[13px]">{place}</div>}
          <Row k={t('map.places.coordinates')} v={formatCoords(loc.lat, loc.lon)} />
          {loc.alt !== null && <Row k={t('map.places.altitude')} v={t('map.places.altitudeValue', { m: String(Math.round(loc.alt)) })} />}
          <Row k={t('map.places.source')} v={locationSourceLabel(loc.source)} />
        </>
      )}
      {!loc && count <= 1 && <div className="mb-2 text-muted">{t('map.places.noLocation')}</div>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button size="sm" onClick={() => openSetLocation(loc ? { lat: loc.lat, lon: loc.lon } : null)}>
          <LocateFixed size={12} /> {loc ? t('map.places.change') : t('map.places.setLocation')}
        </Button>
        {loc && (
          <Button size="sm" variant="ghost" onClick={showOnMap}>
            <Globe size={12} /> {t('map.showOnMap')}
          </Button>
        )}
        {(loc || count > 1) && (
          <Button size="sm" variant="ghost" onClick={() => void removeLocation()}>
            <MapPinOff size={12} /> {t('common.remove')}
          </Button>
        )}
        {(loc?.source === 'manual' || loc?.source === 'gpx') && (
          <Button size="sm" variant="ghost" onClick={() => void revert().catch((e) => toastError(e, 'map.revertLocation'))} title={t('map.places.revertHint')}>
            <RotateCcw size={12} /> {t('map.places.revert')}
          </Button>
        )}
      </div>
    </Section>
  )
}
