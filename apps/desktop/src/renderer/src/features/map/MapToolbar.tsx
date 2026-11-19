import { Building, Globe, Mountain, PanelBottom, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { ClustersDTO } from '@shared/contract/geo'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { IconButton, Tabs, Toggle } from '../../components/ui'
import type { BaseStyle, MapLook } from './style'
import { sourceLabel } from './state'
import { withoutArea } from './mapModel'

/** Header of the map view: what is shown (with a reset to all photos), counts, basemap and 3D toggles, strip toggle. */
export function MapToolbar({
  data,
  look,
  setLook,
  split,
  onToggleSplit
}: {
  data: ClustersDTO | null
  look: MapLook
  setLook: (patch: Partial<MapLook>) => void
  split: boolean
  onToggleSplit: () => void
}) {
  const nav = useApp((s) => s.nav)
  const filters = withoutArea(useApp((s) => s.filters))
  const search = useApp((s) => s.search)
  // The map's own area leaf narrows only the grid, not what the map shows: it doesn't count as "filtered".
  const showAll = () => {
    const st = useApp.getState()
    st.setFilters(null)
    st.setSearch('')
    st.go({ view: 'map', source: { kind: 'builtin', key: 'all' }, label: t('map.label.map') })
  }
  const filtered = !(nav.source.kind === 'builtin' && nav.source.key === 'all') || !!filters || !!search.trim()

  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
      <Globe size={15} className="text-muted" />
      <div className="min-w-0 truncate text-[13px] font-medium">
        {filtered ? (nav.label === t('map.label.map') ? sourceLabel() : nav.label) : t('map.allPhotos')}
      </div>
      {filtered && (
        <button
          onClick={showAll}
          className="flex items-center gap-1 rounded bg-elev px-1.5 text-[11px] text-muted hover:text-fg"
          title={t('map.toolbar.showAll')}
        >
          {t(filters || search.trim() ? 'map.toolbar.filtered' : 'map.toolbar.source')} <X size={11} />
        </button>
      )}
      <div className="tabular text-[12px] text-faint">
        {data
          ? data.noGps
            ? t('map.toolbar.onMapNoGps', { count: fmtCount(data.total), noGps: fmtCount(data.noGps) })
            : t('map.toolbar.onMap', { count: fmtCount(data.total) })
          : ''}
      </div>
      <div className="flex-1" />
      <Tabs<BaseStyle>
        value={look.base}
        onChange={(base) => setLook({ base })}
        tabs={[
          { id: 'vector', label: t('map.label.map') },
          { id: 'satellite', label: t('map.toolbar.satellite') },
          { id: 'raster', label: t('map.toolbar.osm') }
        ]}
      />
      <label className="flex items-center gap-1.5 text-[12px] text-muted" title={t('map.toolbar.terrain')}>
        <Mountain size={13} />
        <Toggle checked={look.terrain} onChange={(terrain) => setLook({ terrain })} label={t('map.toolbar.terrain')} />
      </label>
      <label className="flex items-center gap-1.5 text-[12px] text-muted" title={t('map.toolbar.buildings')}>
        <Building size={13} />
        <Toggle checked={look.buildings} onChange={(buildings) => setLook({ buildings })} label={t('map.toolbar.buildings')} />
      </label>
      <IconButton label={t('map.toolbar.split')} active={split} onClick={onToggleSplit}>
        <PanelBottom size={15} />
      </IconButton>
    </div>
  )
}
