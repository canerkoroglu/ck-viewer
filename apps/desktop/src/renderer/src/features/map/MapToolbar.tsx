import { Building, Globe, Mountain, PanelBottom, X } from 'lucide-react'
import type { ClustersDTO } from '@shared/contract/geo'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { IconButton, Tabs, Toggle } from '../../components/ui'
import type { BaseStyle, MapLook } from './style'
import { sourceLabel } from './state'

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
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const showAll = () => useApp.getState().go({ view: 'map', source: { kind: 'builtin', key: 'all' }, label: 'Map' })
  const filtered = !(nav.source.kind === 'builtin' && nav.source.key === 'all') || !!filters || !!search.trim()

  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
      <Globe size={15} className="text-muted" />
      <div className="min-w-0 truncate text-[13px] font-medium">{filtered ? (nav.label === 'Map' ? sourceLabel() : nav.label) : 'All Photos'}</div>
      {filtered && (
        <button
          onClick={showAll}
          className="flex items-center gap-1 rounded bg-elev px-1.5 text-[11px] text-muted hover:text-fg"
          title="Show all photos on the map"
        >
          {filters || search.trim() ? 'filtered' : 'source'} <X size={11} />
        </button>
      )}
      <div className="tabular text-[12px] text-faint">
        {data ? `${fmtCount(data.total)} on map${data.noGps ? ` · ${fmtCount(data.noGps)} without location` : ''}` : ''}
      </div>
      <div className="flex-1" />
      <Tabs<BaseStyle>
        value={look.base}
        onChange={(base) => setLook({ base })}
        tabs={[
          { id: 'vector', label: 'Map' },
          { id: 'satellite', label: 'Satellite' },
          { id: 'raster', label: 'OSM' }
        ]}
      />
      <label className="flex items-center gap-1.5 text-[12px] text-muted" title="3D terrain">
        <Mountain size={13} />
        <Toggle checked={look.terrain} onChange={(terrain) => setLook({ terrain })} label="3D terrain" />
      </label>
      <label className="flex items-center gap-1.5 text-[12px] text-muted" title="3D buildings">
        <Building size={13} />
        <Toggle checked={look.buildings} onChange={(buildings) => setLook({ buildings })} label="3D buildings" />
      </label>
      <IconButton label="Photos in this area (Shift+M)" active={split} onClick={onToggleSplit}>
        <PanelBottom size={15} />
      </IconButton>
    </div>
  )
}
