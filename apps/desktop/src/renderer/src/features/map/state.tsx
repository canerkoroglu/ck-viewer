import { useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import type { QuerySpec, RuleNode, Source } from '@shared/query'
import { rpc } from '../../lib/rpc'
import { tiles } from '../../lib/tiles'
import { useApp, type AppState } from '../../stores/app'
import { PanelBoundary } from '../../components/ErrorBoundary'
import { withoutArea } from './mapModel'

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
let browseLabel = 'All Photos'
useApp.subscribe((s) => {
  if (s.nav.view === 'browse') browseLabel = s.nav.label
})
export const sourceLabel = (): string => browseLabel

/** Select a photo of the current query and open it in the viewer. */
export async function openInViewer(photoId: number): Promise<boolean> {
  const st = useApp.getState()
  if (!st.queryId) return false
  const pos = await rpc('query.positionOf', { queryId: st.queryId, photoId })
  if (pos < 0) return false
  tiles.ensure(pos - 10, pos + 10)
  st.select(photoId, pos, 'single')
  st.set('viewerOpen', true)
  return true
}

/** Select a photo of the current query (inspector follows) without opening the viewer. */
export async function selectPhoto(photoId: number, toggle = false): Promise<void> {
  const st = useApp.getState()
  if (!st.queryId) return
  const pos = await rpc('query.positionOf', { queryId: st.queryId, photoId })
  if (pos < 0) return
  tiles.ensure(pos - 10, pos + 10)
  st.select(photoId, pos, toggle ? 'toggle' : 'single')
}

/**
 * Mount a modal component outside the React tree of the caller (context menus, inspector), inside its own
 * error boundary (`name` is shown in the crash notice; dismissing it closes the modal).
 */
export function mountModal<P extends object>(Component: ComponentType<P & { onClose: () => void }>, props: P, name = 'this dialog'): void {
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
