import { t } from '@shared/i18n'
import type { FeatureModule } from '../types'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { useApp } from '../../stores/app'
import { registerPhotoMenu } from '../../components/contextMenu'
import { registerSearchSuggest } from '../../components/SearchBox'
import { MapView } from './MapView'
import { MapsPanel } from './MapsPanel'
import { LocationPanel, PlacesSection, cachedPlaces, removeLocation } from './Places'
import { openSetLocation } from './SetLocationSheet'
import { openGeotagGpx } from './GeotagGpxSheet'

/** Map, places tree, location editing (GEO-02…06), geotagging from GPX track logs (GEO-09). */

async function focusedLocation(): Promise<{ lat: number; lon: number } | null> {
  const id = useApp.getState().focusId
  if (id === null) return null
  const d = await rpc('photo.detail', { id }).catch(logged('map.focusedLocation', null))
  return d?.location ? { lat: d.location.lat, lon: d.location.lon } : null
}

function init(): void {
  registerPhotoMenu({
    async items() {
      const loc = await focusedLocation()
      return [
        { id: 'geo:set', label: t(loc ? 'map.menu.changeLocation' : 'map.menu.setLocation') },
        ...(loc
          ? [
              { id: 'geo:show', label: t('map.showOnMap') },
              { id: 'geo:clear', label: t('map.menu.removeLocation') }
            ]
          : []),
        { id: 'geo:gpx', label: t('map.menu.geotagGpx') }
      ]
    },
    async run(id) {
      if (!id.startsWith('geo:')) return false
      const loc = await focusedLocation()
      if (id === 'geo:set') openSetLocation(loc)
      else if (id === 'geo:show' && loc)
        useApp.getState().go({ view: 'map', label: t('map.label.map'), params: { focus: { ...loc, zoom: 15 }, photoId: useApp.getState().focusId } })
      else if (id === 'geo:clear') await removeLocation()
      else if (id === 'geo:gpx') await openGeotagGpx()
      return true
    }
  })

  // Places in the library as search suggestions ("place:Rome").
  registerSearchSuggest(async (text) => {
    const q = text.trim().split(/\s+/).pop()?.toLowerCase() ?? ''
    if (q.length < 2 || q.includes(':')) return []
    const out: { label: string; hint: string; insert: string; n: number }[] = []
    const add = (label: string, hint: string, n: number) => out.push({ label, hint, insert: `place:"${label}"`, n })
    for (const c of cachedPlaces()) {
      if (c.name.toLowerCase().startsWith(q)) add(c.name, t('map.suggest.country'), c.count)
      for (const r of c.regions) {
        if (r.admin1?.toLowerCase().startsWith(q)) add(r.admin1, t('map.suggest.region', { country: c.name }), r.count)
        for (const ci of r.cities) if (ci.city.toLowerCase().startsWith(q)) add(ci.city, t('map.suggest.city', { country: c.name }), ci.count)
      }
    }
    return out
      .sort((a, b) => b.n - a.n)
      .slice(0, 4)
      .map(({ label, hint, insert }) => ({ label, hint, insert }))
  })
}

export const feature: FeatureModule = {
  id: 'map',
  sidebar: [{ order: 120, Component: PlacesSection }],
  views: { map: MapView },
  inspector: [{ order: 50, Component: LocationPanel }],
  settings: [{ order: 40, title: 'Maps & Places', label: 'map.settingsTitle', Component: MapsPanel }],
  init
}
