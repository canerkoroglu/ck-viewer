import { useEffect, useState } from 'react'
import { ImageOff, LayoutGrid } from 'lucide-react'
import type { AreaPhotosDTO, BBox, ClustersDTO } from '@shared/contract/geo'
import { and, type QuerySpec } from '@shared/query'
import { rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { logged, reportError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Tabs, Toggle } from '../../components/ui'
import { prefetchLocations } from './hoverSync'
import { STRIP_LIMIT, stripRule, withArea, type StripTab } from './mapModel'
import { StripTile } from './StripTile'

/** Bottom strip of the map view: photos in view/area, and photos without location (drag onto the map). */
export function AreaStrip({
  area,
  viewport,
  spec,
  rev,
  onClearArea,
  live,
  onToggleLive
}: {
  area: BBox | null
  viewport: BBox
  spec: QuerySpec
  /** The map's latest clusters: the strip refetches whenever the map refreshes (geo / library changes). */
  rev: ClustersDTO | null
  onClearArea: () => void
  /** A selected area filters the main grid as it changes (GEO-02). */
  live: boolean
  onToggleLive: () => void
}) {
  const [tab, setTab] = useState<StripTab>('area')
  const [res, setRes] = useState<AreaPhotosDTO | null>(null)
  const bbox = area ?? viewport
  useEffect(() => {
    let alive = true
    const p = tab === 'area' ? rpc('geo.areaPhotos', { spec, bbox, limit: STRIP_LIMIT }) : rpc('geo.noLocation', { spec, limit: STRIP_LIMIT })
    p.then((r) => {
      if (!alive) return
      setRes(r)
      // Hovering strip tiles then finds their markers without a lookup each.
      if (tab === 'area') prefetchLocations(r.tiles.map((x) => x.id)).catch(logged('map.strip.prefetch'))
    }).catch((e) => {
      reportError('map.strip', e)
      if (alive) setRes(null)
    })
    return () => {
      alive = false
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `rev` is the refresh trigger (not read).
  }, [tab, bbox, spec, rev])

  /** Hand the same query to the grid, narrowed by the area / a bbox / no-location rule (filters stay editable there). */
  const showInGrid = () => {
    const st = useApp.getState()
    const filters = tab === 'area' && area ? withArea(spec.rules ?? null, area) : spec.rules ? and(spec.rules, stripRule(tab, bbox)) : stripRule(tab, bbox)
    st.go({ view: 'browse', source: spec.source, label: tab === 'area' ? (area ? 'Map area' : 'Photos in this area') : 'Without location' })
    st.setFilters(filters)
    st.setSearch(spec.text ?? '')
  }

  return (
    <div className="flex h-[188px] shrink-0 flex-col border-t border-line bg-panel">
      <div className="flex h-8 shrink-0 items-center gap-2 px-3">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'area', label: `${area ? 'In area' : 'In view'}${tab === 'area' && res ? ` (${fmtCount(res.total)})` : ''}` },
            { id: 'nogps', label: `No location${tab === 'nogps' && res ? ` (${fmtCount(res.total)})` : ''}` }
          ]}
        />
        {tab === 'nogps' && <span className="text-[11px] text-faint">Drag photos onto the map to set their location</span>}
        <div className="flex-1" />
        {tab === 'area' && (
          <span className="flex items-center gap-1.5 text-[11px] text-muted" title="A selected area filters the main grid as you draw it">
            <Toggle checked={live} onChange={onToggleLive} label="Filter grid by area" />
            Filter grid by area
          </span>
        )}
        {area && tab === 'area' && (
          <Button size="sm" variant="ghost" onClick={onClearArea}>
            Clear area
          </Button>
        )}
        <Button size="sm" onClick={showInGrid} disabled={!res?.total}>
          <LayoutGrid size={12} /> Show in Grid
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 gap-1.5 overflow-x-auto overflow-y-hidden px-3 pb-2">
        {res?.tiles.map((t) => (
          <StripTile key={t.id} t={t} />
        ))}
        {res && !res.tiles.length && (
          <div className="flex w-full items-center justify-center gap-2 text-[12px] text-faint">
            <ImageOff size={14} /> {tab === 'area' ? 'No geotagged photos here' : 'Every photo has a location'}
          </div>
        )}
        {res && res.total > res.tiles.length && (
          <button onClick={showInGrid} className="flex w-28 shrink-0 items-center justify-center rounded bg-elev text-[12px] text-muted hover:text-fg">
            +{fmtCount(res.total - res.tiles.length)} more
          </button>
        )}
      </div>
    </div>
  )
}
