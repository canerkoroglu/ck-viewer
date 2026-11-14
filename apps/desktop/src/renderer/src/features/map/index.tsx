import type { FeatureModule } from '../types'
import { errMessage, rpc } from '../../lib/rpc'
import { undoAction } from '../../lib/actions'
import { selectionDto, useApp } from '../../stores/app'
import { registerPhotoMenu } from '../../components/contextMenu'
import { registerSearchSuggest } from '../../components/SearchBox'
import { MapView } from './MapView'
import { MapsPanel } from './MapsPanel'
import { LocationPanel, PlacesSection, cachedPlaces } from './Places'
import { openSetLocation } from './SetLocationSheet'

/** Map, places tree, location editing (GEO-02…06). */

async function focusedLocation(): Promise<{ lat: number; lon: number } | null> {
  const id = useApp.getState().focusId
  if (id === null) return null
  const d = await rpc('photo.detail', { id }).catch(() => null)
  return d?.location ? { lat: d.location.lat, lon: d.location.lon } : null
}

function init(): void {
  registerPhotoMenu({
    async items() {
      const loc = await focusedLocation()
      return [
        { id: 'geo:set', label: loc ? 'Change Location…' : 'Set Location…' },
        ...(loc
          ? [
              { id: 'geo:show', label: 'Show on Map' },
              { id: 'geo:clear', label: 'Remove Location' }
            ]
          : [])
      ]
    },
    async run(id) {
      if (!id.startsWith('geo:')) return false
      const loc = await focusedLocation()
      if (id === 'geo:set') openSetLocation(loc)
      else if (id === 'geo:show' && loc)
        useApp.getState().go({ view: 'map', label: 'Map', params: { focus: { ...loc, zoom: 15 }, photoId: useApp.getState().focusId } })
      else if (id === 'geo:clear') {
        const sel = selectionDto()
        if (sel)
          await rpc('geo.clearLocation', { selection: sel })
            .then(
              (n) =>
                n &&
                useApp
                  .getState()
                  .toast(n === 1 ? 'Location removed' : `Location removed from ${n} photos`, 'success', { label: 'Undo', run: () => void undoAction() })
            )
            .catch((e) => useApp.getState().toast(errMessage(e), 'error'))
      }
      return true
    }
  })

  // Places in the library as search suggestions ("place:Rome").
  registerSearchSuggest(async (text) => {
    const t = text.trim().split(/\s+/).pop()?.toLowerCase() ?? ''
    if (t.length < 2 || t.includes(':')) return []
    const out: { label: string; hint: string; insert: string; n: number }[] = []
    const add = (label: string, hint: string, n: number) => out.push({ label, hint, insert: `place:"${label}"`, n })
    for (const c of cachedPlaces()) {
      if (c.name.toLowerCase().startsWith(t)) add(c.name, 'Country', c.count)
      for (const r of c.regions) {
        if (r.admin1?.toLowerCase().startsWith(t)) add(r.admin1, `Region · ${c.name}`, r.count)
        for (const ci of r.cities) if (ci.city.toLowerCase().startsWith(t)) add(ci.city, `City · ${c.name}`, ci.count)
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
  settings: [{ order: 40, title: 'Maps & Places', Component: MapsPanel }],
  init
}
