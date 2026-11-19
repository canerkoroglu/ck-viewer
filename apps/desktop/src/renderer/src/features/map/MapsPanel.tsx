import { useEffect, useState } from 'react'
import { House } from 'lucide-react'
import { t } from '@shared/i18n'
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
      <Group title={t('map.panel.map')}>
        <Choice<BaseStyle>
          label={t('map.panel.baseMap')}
          value={s['map.style']}
          onChange={(v) => void setSetting('map.style', v)}
          options={[
            { id: 'vector', title: t('map.panel.vectorTitle'), description: t('map.panel.vectorDesc') },
            { id: 'satellite', title: t('map.panel.satelliteTitle'), description: t('map.panel.satelliteDesc') },
            { id: 'raster', title: t('map.panel.rasterTitle'), description: t('map.panel.rasterDesc') }
          ]}
        />
        <Field label={t('map.panel.terrain')} description={t('map.panel.terrainDesc')}>
          <Toggle checked={s['map.terrain']} onChange={(v) => void setSetting('map.terrain', v)} label={t('map.panel.terrain')} />
        </Field>
        <Field label={t('map.panel.buildings')} description={t('map.panel.buildingsDesc')}>
          <Toggle checked={s['map.buildings3d']} onChange={(v) => void setSetting('map.buildings3d', v)} label={t('map.panel.buildings')} />
        </Field>
        <Field label={t('map.panel.cacheLimit')} description={t('map.panel.cacheLimitDesc')}>
          <NumberField
            value={s['map.cacheGB']}
            min={0.25}
            max={64}
            step={0.25}
            suffix={t('map.panel.gb')}
            onCommit={(v) => void setSetting('map.cacheGB', v)}
          />
        </Field>
      </Group>
      <OfflineMapsGroup />
      <Group title={t('map.panel.places')}>
        <Field
          label={t('map.panel.offlineNames')}
          description={status ? (status.geonames ? t('map.panel.offlineNamesDesc', { attribution: status.attribution }) : t('map.panel.geonamesMissing')) : ''}
        >
          {status && (status.geonames ? <Badge tone="ok">{t('map.panel.available')}</Badge> : <Badge tone="err">{t('map.panel.missing')}</Badge>)}
          {!!status?.ungeocoded && <Badge tone="accent">{t('map.panel.pending', { count: String(status.ungeocoded) })}</Badge>}
        </Field>
        <Field
          label={t('map.panel.online')}
          description={
            s['geo.onlineSearch']
              ? t('map.panel.onlineOn', {
                  provider: t(s['geo.onlineProvider'] === 'photon' ? 'map.panel.onlinePhoton' : 'map.panel.onlineNominatim')
                })
              : t('map.panel.onlineOff')
          }
        >
          <Toggle checked={s['geo.onlineSearch']} onChange={(v) => void setSetting('geo.onlineSearch', v)} label={t('map.panel.online')} />
        </Field>
        {s['geo.onlineSearch'] && (
          <Choice<'photon' | 'nominatim'>
            label={t('map.panel.provider')}
            value={s['geo.onlineProvider']}
            onChange={(v) => void setSetting('geo.onlineProvider', v)}
            options={[
              { id: 'photon', title: 'Photon', description: t('map.panel.photonDesc') },
              {
                id: 'nominatim',
                title: 'Nominatim',
                description: t('map.panel.nominatimDesc')
              }
            ]}
          />
        )}
      </Group>
      <Group title={t('map.panel.events')}>
        <Field label={t('map.panel.gap')} description={t('map.panel.gapDesc')}>
          <NumberField
            value={s['events.gapHours']}
            min={1}
            max={168}
            step={1}
            suffix={t('map.panel.hours')}
            onCommit={(v) => void setSetting('events.gapHours', v)}
          />
        </Field>
        <Field label={t('map.panel.trip')} description={t('map.panel.tripDesc')}>
          <NumberField
            value={s['events.tripKm']}
            min={10}
            max={5000}
            step={10}
            suffix={t('map.panel.km')}
            onCommit={(v) => void setSetting('events.tripKm', v)}
          />
        </Field>
        <Field
          label={
            <span className="flex items-center gap-1.5">
              <House size={13} /> {t('map.panel.home')}
            </span>
          }
          description={
            home
              ? t('map.panel.homeDesc', {
                  place: home.label ?? `${home.lat.toFixed(3)}, ${home.lon.toFixed(3)}`,
                  source: t(
                    home.source === 'setting' ? 'map.panel.homeSetting' : home.source === 'library' ? 'map.panel.homeLibrary' : 'map.panel.homeTimezone'
                  )
                })
              : t('map.panel.homeUnknown')
          }
        >
          <Button size="sm" onClick={() => setPicking(!picking)}>
            {picking ? t('common.cancel') : t('map.panel.change')}
          </Button>
          {s['events.home'] && (
            <Button size="sm" variant="ghost" onClick={() => void setSetting('events.home', null)}>
              {t('map.panel.detect')}
            </Button>
          )}
        </Field>
        {picking && (
          <PlacePicker
            placeholder={t('map.panel.homeSearch')}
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
