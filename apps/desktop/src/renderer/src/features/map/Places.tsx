import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Globe, LocateFixed, MapPin, MapPinOff, RotateCcw } from 'lucide-react'
import type { PlaceTreeCountry } from '@shared/contract/geo'
import type { Source } from '@shared/query'
import { native, onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp, selectionDto } from '../../stores/app'
import { SidebarItem, SidebarSection } from '../../components/Sidebar'
import { Button, Row, Section } from '../../components/ui'
import type { InspectorProps } from '../types'
import { MiniMap } from './MiniMap'
import { formatCoords } from './coords'
import { openSetLocation } from './SetLocationSheet'

/** Places tree data (shared by the sidebar and search suggestions), refreshed on geo/library changes. */
let placesCache: PlaceTreeCountry[] = []
export const cachedPlaces = (): PlaceTreeCountry[] => placesCache

export function usePlaces(): PlaceTreeCountry[] {
  const [tree, setTree] = useState<PlaceTreeCountry[]>(placesCache)
  const load = useCallback(
    () =>
      void rpc('geo.places', {})
        .then((t) => {
          placesCache = t
          setTree(t)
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
    const r = await native('menu.popup', { items: [{ id: 'map', label: 'Show on Map' }] })
    if (r === 'map') useApp.getState().go({ view: 'map', source, label })
  }
  return (
    <SidebarItem
      icon={icon}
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
    <SidebarSection title="Places">
      <SidebarItem icon={<Globe size={14} />} label="Map" view="map" />
      {tree.map((c) => (
        <CountryNode key={c.cc} c={c} />
      ))}
    </SidebarSection>
  )
}

const SOURCE_LABEL: Record<string, string> = { exif: 'Camera', xmp: 'XMP sidecar', manual: 'Set manually', gpx: 'GPX track', inferred: 'Inferred' }

/** Remove the location of the selection (success toast with Undo; failures toast). */
export async function removeLocation(): Promise<void> {
  const sel = selectionDto()
  if (!sel) return
  try {
    const n = await rpc('geo.clearLocation', { selection: sel })
    if (n)
      useApp.getState().toast(n === 1 ? 'Location removed' : `Location removed from ${n} photos`, 'success', { label: 'Undo', run: () => void undoAction() })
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
        n ? 'Camera location restored' : 'No camera location to restore',
        n ? 'success' : 'info',
        n ? { label: 'Undo', run: () => void undoAction() } : undefined
      )
  }
  const showOnMap = () => {
    if (!loc) return
    useApp.getState().go({ view: 'map', label: 'Map', params: { focus: { lat: loc.lat, lon: loc.lon, zoom: 15 }, photoId: detail.id } })
  }
  const place = loc ? [loc.city, loc.admin1, loc.country].filter(Boolean).join(', ') : ''
  return (
    <Section title={count > 1 ? `Location · ${count} selected` : 'Location'}>
      {loc && (
        <>
          <button onClick={showOnMap} className="mb-2 block w-full overflow-hidden rounded-md border border-line" title="Show on Map">
            <MiniMap lat={loc.lat} lon={loc.lon} zoom={11} hoverSync className="pointer-events-none h-36 w-full" />
          </button>
          {place && <div className="mb-1 truncate text-[13px]">{place}</div>}
          <Row k="Coordinates" v={formatCoords(loc.lat, loc.lon)} />
          {loc.alt !== null && <Row k="Altitude" v={`${Math.round(loc.alt)} m`} />}
          <Row k="Source" v={SOURCE_LABEL[loc.source] ?? loc.source} />
        </>
      )}
      {!loc && count <= 1 && <div className="mb-2 text-muted">No location</div>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button size="sm" onClick={() => openSetLocation(loc ? { lat: loc.lat, lon: loc.lon } : null)}>
          <LocateFixed size={12} /> {loc ? 'Change…' : 'Set Location…'}
        </Button>
        {loc && (
          <Button size="sm" variant="ghost" onClick={showOnMap}>
            <Globe size={12} /> Show on Map
          </Button>
        )}
        {(loc || count > 1) && (
          <Button size="sm" variant="ghost" onClick={() => void removeLocation()}>
            <MapPinOff size={12} /> Remove
          </Button>
        )}
        {loc?.source === 'manual' && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void revert().catch((e) => toastError(e, 'map.revertLocation'))}
            title="Restore the location recorded by the camera"
          >
            <RotateCcw size={12} /> Revert
          </Button>
        )}
      </div>
    </Section>
  )
}
