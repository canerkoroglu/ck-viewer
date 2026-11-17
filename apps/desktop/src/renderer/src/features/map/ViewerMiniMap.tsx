import { t } from '@shared/i18n'
import { MapPin } from 'lucide-react'
import type { LocationDTO } from '@shared/types'
import { useApp } from '../../stores/app'
import { MiniMap } from './MiniMap'

/**
 * Mini-map corner of the full-screen viewer (GEO-05; toggled with M / the toolbar pin). Stays mounted while the
 * viewer is open so stepping between photos only moves the pin; hidden for photos without a location.
 * Clicking it closes the viewer and shows the photo on the map view.
 */
export function ViewerMiniMap({ location, photoId }: { location: LocationDTO | null; photoId: number | null }) {
  const show = () => {
    if (!location) return
    const st = useApp.getState()
    st.set('viewerOpen', false)
    st.go({ view: 'map', label: t('map.label.map'), params: { focus: { lat: location.lat, lon: location.lon, zoom: 15 }, photoId } })
  }
  const place = location && [location.city, location.country].filter(Boolean).join(', ')
  return (
    <div
      role="button"
      tabIndex={location ? 0 : -1}
      onClick={show}
      onKeyDown={(e) => e.key === 'Enter' && show()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-label={t('map.showOnMapLower')}
      title={t('map.showOnMapLower')}
      className={
        location
          ? 'absolute right-3 top-3 z-10 h-40 w-60 cursor-pointer overflow-hidden rounded-lg border border-white/20 bg-black/60 shadow-lg hover:border-white/50'
          : 'hidden'
      }
    >
      <MiniMap lat={location?.lat ?? null} lon={location?.lon ?? null} zoom={13} className="pointer-events-none h-full w-full" />
      {place && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 truncate bg-black/60 px-2 py-0.5 text-left text-[11px] text-white/85">
          <MapPin size={11} className="shrink-0" />
          <span className="truncate">{place}</span>
        </span>
      )}
    </div>
  )
}
