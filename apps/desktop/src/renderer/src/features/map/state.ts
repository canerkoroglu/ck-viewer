import { createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import type { QuerySpec } from '@shared/query'
import { rpc } from '../../lib/rpc'
import { tiles } from '../../lib/tiles'
import { useApp, type AppState } from '../../stores/app'

/** Shared helpers of the map feature (spec of the current view, viewer opening, modal mounting). */

/** The query the grid shows (source + filters + search); the map mirrors it. */
export function currentSpec(s: AppState = useApp.getState()): QuerySpec {
  return { source: s.nav.source, rules: s.filters ?? undefined, text: s.search.trim() || undefined }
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

/** Mount a modal component outside the React tree of the caller (context menus, inspector). */
export function mountModal<P extends object>(Component: ComponentType<P & { onClose: () => void }>, props: P): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const onClose = () => {
    root.unmount()
    host.remove()
  }
  root.render(createElement(Component, { ...props, onClose }))
}
