import { useEffect, useState } from 'react'
import { House } from 'lucide-react'
import type { GeoStatusDTO } from '@shared/contract/geo'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { Button, Input, Toggle } from '../../components/ui'
import { Badge, Choice, Field, Group } from '../settings/parts'
import { setSetting, useSettings } from '../settings/useSettings'
import type { BaseStyle } from './style'
import { OfflineMapsGroup, PlacePicker } from './OfflineMaps'

/**
 * Settings → Maps & Places: basemap, terrain/buildings, tile cache, offline maps, offline geocoding and opt-in online
 * place search, events/trips parameters and home.
 */

function NumberField({
  value,
  min,
  max,
  step,
  onCommit,
  suffix
}: {
  value: number
  min: number
  max: number
  step: number
  onCommit: (v: number) => void
  suffix: string
}) {
  const [draft, setDraft] = useState(String(value))
  // A new committed value replaces the draft (adjusted during render, not in an effect).
  const [shown, setShown] = useState(value)
  if (shown !== value) {
    setShown(value)
    setDraft(String(value))
  }
  const commit = () => {
    const n = Number(draft)
    if (Number.isFinite(n) && n >= min && n <= max && n !== value) onCommit(n)
    else setDraft(String(value))
  }
  return (
    <span className="flex items-center gap-1.5">
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className="w-20 text-right"
      />
      <span className="text-[12px] text-muted">{suffix}</span>
    </span>
  )
}

export function MapsPanel() {
  const s = useSettings()
  const [status, setStatus] = useState<GeoStatusDTO | null>(null)
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    const load = () => void rpc('geo.status', {}).then(setStatus).catch(logged('settings.maps.status'))
    load()
    const offs = [onEvent('settings.changed', ({ key }) => key.startsWith('events.') && load()), onEvent('geo.changed', load), onEvent('events.changed', load)]
    return () => offs.forEach((o) => o())
  }, [])
  if (!s) return null
  const home = status?.home
  return (
    <>
      <Group title="Map">
        <Choice<BaseStyle>
          label="Base map"
          value={s['map.style']}
          onChange={(v) => void setSetting('map.style', v)}
          options={[
            { id: 'vector', title: 'Map', description: 'OpenFreeMap vector map from OpenStreetMap data, with labels in many languages.' },
            { id: 'satellite', title: 'Satellite', description: 'Sentinel-2 cloudless imagery by EOX (CC BY 4.0), up to city scale.' },
            { id: 'raster', title: 'OpenStreetMap', description: 'Classic OpenStreetMap raster tiles.' }
          ]}
        />
        <Field
          label="3D terrain"
          description="Elevation from open terrain tiles, slightly exaggerated. Tilt the map (right-drag or Ctrl-drag) to see mountains."
        >
          <Toggle checked={s['map.terrain']} onChange={(v) => void setSetting('map.terrain', v)} label="3D terrain" />
        </Field>
        <Field label="3D buildings" description="Extruded buildings when zoomed in close.">
          <Toggle checked={s['map.buildings3d']} onChange={(v) => void setSetting('map.buildings3d', v)} label="3D buildings" />
        </Field>
        <Field
          label="Map cache limit"
          description="Map tiles you view are cached for 30 days and keep working without a connection or in Offline mode. The oldest are removed above this size."
        >
          <NumberField value={s['map.cacheGB']} min={0.25} max={64} step={0.25} suffix="GB" onCommit={(v) => void setSetting('map.cacheGB', v)} />
        </Field>
      </Group>
      <OfflineMapsGroup />
      <Group title="Places">
        <Field
          label="Offline place names"
          description={
            status
              ? status.geonames
                ? `${status.attribution}. Photos are matched to the nearest city on this Mac; nothing is sent anywhere.`
                : 'The GeoNames dataset is missing from this installation.'
              : ''
          }
        >
          {status && (status.geonames ? <Badge tone="ok">Available</Badge> : <Badge tone="err">Missing</Badge>)}
          {!!status?.ungeocoded && <Badge tone="accent">{status.ungeocoded} pending</Badge>}
        </Field>
        <Field
          label="Online place search"
          description={
            s['geo.onlineSearch']
              ? `On: when you search for a place (Set Location, map search) and press Enter, the search text — and nothing else — is sent to ${s['geo.onlineProvider'] === 'photon' ? 'Photon by Komoot (photon.komoot.io)' : 'OpenStreetMap Nominatim (nominatim.openstreetmap.org)'}. Results are marked “online”; requests appear in Settings › Privacy. Photo locations are still named offline.`
              : 'Off: place search uses only the built-in GeoNames data. Turn on to also find addresses, landmarks and small places online.'
          }
        >
          <Toggle checked={s['geo.onlineSearch']} onChange={(v) => void setSetting('geo.onlineSearch', v)} label="Online place search" />
        </Field>
        {s['geo.onlineSearch'] && (
          <Choice<'photon' | 'nominatim'>
            label="Online search provider"
            value={s['geo.onlineProvider']}
            onChange={(v) => void setSetting('geo.onlineProvider', v)}
            options={[
              { id: 'photon', title: 'Photon', description: 'By Komoot, from OpenStreetMap data (photon.komoot.io). Fair-use public service.' },
              {
                id: 'nominatim',
                title: 'Nominatim',
                description: 'Operated by the OpenStreetMap Foundation (nominatim.openstreetmap.org). At most one request per second.'
              }
            ]}
          />
        )}
      </Group>
      <Group title="Events & Trips">
        <Field label="New event after a gap of" description="Photos further apart in time start a new event.">
          <NumberField value={s['events.gapHours']} min={1} max={168} step={1} suffix="hours" onCommit={(v) => void setSetting('events.gapHours', v)} />
        </Field>
        <Field label="Trip distance" description="Days spent at least this far from home are grouped into trips.">
          <NumberField value={s['events.tripKm']} min={10} max={5000} step={10} suffix="km" onCommit={(v) => void setSetting('events.tripKm', v)} />
        </Field>
        <Field
          label={
            <span className="flex items-center gap-1.5">
              <House size={13} /> Home
            </span>
          }
          description={
            home
              ? `${home.label ?? `${home.lat.toFixed(3)}, ${home.lon.toFixed(3)}`} — ${home.source === 'setting' ? 'set by you' : home.source === 'library' ? 'where most of your photos were taken' : 'from this Mac’s time zone'}`
              : 'Unknown until photos with a location are added.'
          }
        >
          <Button size="sm" onClick={() => setPicking(!picking)}>
            {picking ? 'Cancel' : 'Change…'}
          </Button>
          {s['events.home'] && (
            <Button size="sm" variant="ghost" onClick={() => void setSetting('events.home', null)}>
              Detect automatically
            </Button>
          )}
        </Field>
        {picking && (
          <PlacePicker
            placeholder="Search your home town"
            onPick={(p) => {
              void setSetting('events.home', { lat: p.lat, lon: p.lon, label: p.name })
              setPicking(false)
            }}
          />
        )}
      </Group>
    </>
  )
}
