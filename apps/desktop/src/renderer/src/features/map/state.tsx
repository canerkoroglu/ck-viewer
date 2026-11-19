import { useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { t } from '@shared/i18n'
import type { QuerySpec, RuleNode, Source } from '@shared/query'
import { rpc } from '../../lib/rpc'
import { tiles } from '../../lib/tiles'
import { useApp, type AppState } from '../../stores/app'
import { PanelBoundary } from '../../components/ErrorBoundary'
import { areaOf, withoutArea } from './mapModel'

/** Shared helpers of the map feature (spec of the current view, viewer opening, modal mounting). */

const specOf = (source: Source, filters: RuleNode | null, search: string): QuerySpec => ({
  source,
  rules: withoutArea(filters) ?? undefined,
  text: search.trim() || undefined
})

/** The query the grid shows (source + filters + search) minus the map's own area filter; the map mirrors it. */
export function currentSpec(s: AppState = useApp.getState()): QuerySpec {
  return specOf(s.nav.source, s.filters, s.search)
}

/**
 * The current spec for React: the same object while its content is unchanged (navigating within the map with an
 * equal source keeps it), with its JSON key for comparisons.
 */
export function useMapSpec(): { spec: QuerySpec; specKey: string } {
  const source = useApp((s) => s.nav.source)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const spec = specOf(source, filters, search)
  const specKey = JSON.stringify(spec)
  const [stable, setStable] = useState({ spec, specKey })
  if (stable.specKey === specKey) return stable
  // Adjust-state-during-render: React re-renders right away with the new stable value.
  setStable({ spec, specKey })
  return { spec, specKey }
}

/** Label of the last browsed source (the map view's own nav label is just "Map"). */
let browseLabel: string | null = null
useApp.subscribe((s) => {
  if (s.nav.view === 'browse') browseLabel = s.nav.label
})
export const sourceLabel = (): string => browseLabel ?? t('map.allPhotos')

/** Resolves with the next opened query id after `prev` (or null after 15 s). */
function nextQuery(prev: string | null): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>()
  const timer = window.setTimeout(() => {
    off()
    resolve(null)
  }, 15000)
  const off = useApp.subscribe((s) => {
    if (s.queryId && s.queryId !== prev) {
      window.clearTimeout(timer)
      off()
      resolve(s.queryId)
    }
  })
  return promise
}

/** The grid query reopening after a lookup dropped the area; concurrent lookups (a double-click's clicks) share it. */
let dropping: Promise<string | null> | null = null

/**
 * Position of a photo in the grid query; a photo outside the map's drawn area drops the area (the map shows
 * everything, so any marker/strip photo must stay reachable) and is looked up again in the reopened query.
 */
async function locate(photoId: number): Promise<number> {
  const queryId = useApp.getState().queryId
  if (!queryId) return -1
  const pos = await rpc('query.positionOf', { queryId, photoId })
  if (pos >= 0) return pos
  const st = useApp.getState()
  // Another lookup dropped the area (or the query changed) meanwhile: look again in the current query.
  if (st.queryId !== queryId) return st.queryId ? rpc('query.positionOf', { queryId: st.queryId, photoId }) : -1
  if (!dropping) {
    if (!areaOf(st.filters)) return -1
    dropping = nextQuery(queryId).finally(() => (dropping = null))
    st.setFilters(withoutArea(st.filters))
  }
  const next = await dropping
  return next ? rpc('query.positionOf', { queryId: next, photoId }) : -1
}

/** Select a photo of the current query and open it in the viewer. */
export async function openInViewer(photoId: number): Promise<boolean> {
  const pos = await locate(photoId)
  if (pos < 0) return false
  const st = useApp.getState()
  tiles.ensure(pos - 10, pos + 10)
  st.select(photoId, pos, 'single')
  st.set('viewerOpen', true)
  return true
}

/** Select a photo of the current query (inspector follows) without opening the viewer. */
export async function selectPhoto(photoId: number, toggle = false): Promise<void> {
  const pos = await locate(photoId)
  const st = useApp.getState()
  if (pos < 0) return st.toast(t('map.notInView'), 'info')
  tiles.ensure(pos - 10, pos + 10)
  st.select(photoId, pos, toggle ? 'toggle' : 'single')
}

/**
 * Mount a modal component outside the React tree of the caller (context menus, inspector), inside its own
 * error boundary (`name` is shown in the crash notice; dismissing it closes the modal).
 */
export function mountModal<P extends object>(Component: ComponentType<P & { onClose: () => void }>, props: P, name = t('map.thisDialog')): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const onClose = () => {
    root.unmount()
    host.remove()
  }
  root.render(
    <PanelBoundary name={name} onDismiss={onClose} overlay>
      <Component {...props} onClose={onClose} />
    </PanelBoundary>
  )
}
