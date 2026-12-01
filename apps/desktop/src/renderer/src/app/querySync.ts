import { useEffect, useRef } from 'react'
import type { QuerySpec, Source } from '@shared/query'
import { onEvent, rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { isHiddenSource } from '../features/privacy'
import { tiles } from '../lib/tiles'
import { useApp, type AppState } from '../stores/app'
import { applyRestore } from './session'

/** Source kinds whose membership does not depend on edits (an edit only refreshes tiles in place). */
const STABLE_SOURCES: Partial<Record<Source['kind'], true>> = {
  folder: true,
  root: true,
  year: true,
  event: true,
  place: true,
  bbox: true,
  album: true,
  person: true,
  tag: true,
  cluster: true,
  ids: true,
  dupgroup: true
}

function specOf(s: { source: Source; filters: AppState['filters']; search: string; sort: AppState['sort'] }): QuerySpec {
  return {
    source: s.source,
    rules: s.filters ?? undefined,
    text: s.search.trim() || undefined,
    sort: s.sort ?? undefined
  }
}

/** Sequence of the latest `openQuery` call: older responses are dropped. */
let openSeq = 0

/** Open `spec` in Core and make it the grid's query (closing the previous one); `keepFocus` re-finds the focused photo. */
async function openQuery(spec: QuerySpec, keepFocus: boolean): Promise<void> {
  const st = useApp.getState()
  const n = ++openSeq
  try {
    const r = await rpc('query.open', { spec })
    if (n !== openSeq) return
    const prevQuery = st.queryId
    tiles.reset(r.queryId)
    useApp.getState().setQuery(r.queryId, r.total, r.photos, r.label ?? null)
    // Closing is housekeeping: Core expires abandoned queries anyway.
    if (prevQuery && prevQuery !== r.queryId) void rpc('query.close', { queryId: prevQuery }).catch(() => undefined)
    if (keepFocus && st.focusId !== null) {
      const pos = await rpc('query.positionOf', { queryId: r.queryId, photoId: st.focusId })
      if (pos >= 0) useApp.getState().setFocus(pos, st.focusId)
    }
    tiles.ensure(0, 400)
    if (!keepFocus) void applyRestore(r.queryId)
  } catch (e) {
    if (n === openSeq) {
      useApp.getState().setQuery(null, 0, 0)
      // A locked Hidden collection shows its lock screen instead (Center).
      if (!(isHiddenSource(spec.source) && (e as { code?: string } | null)?.code === 'PERMISSION')) toastError(e, 'query.open')
    }
  }
}

/** Re-open the current query in place (after an invalidation / Core restart), keeping the focused photo. */
function reopenInPlace(): void {
  const s = useApp.getState()
  void openQuery(specOf({ source: s.nav.source, filters: s.filters, search: s.search, sort: s.sort }), true)
}

/** Keeps the open Core query in sync with navigation, filters, search, sort; reacts to invalidations. */
export function useQuerySync() {
  const source = useApp((s) => s.nav.source)
  const filters = useApp((s) => s.filters)
  const search = useApp((s) => s.search)
  const sort = useApp((s) => s.sort)
  const booted = useApp((s) => s.booted)

  useEffect(() => {
    if (booted) void openQuery(specOf({ source, filters, search, sort }), false)
  }, [source, filters, search, sort, booted])

  // Leaving the Hidden collection locks it again (no-op when the lock is off or already closed).
  const wasHidden = useRef(false)
  useEffect(() => {
    const hidden = isHiddenSource(source)
    if (wasHidden.current && !hidden) void rpc('privacy.relock', {}).catch(logged('privacy.relock'))
    wasHidden.current = hidden
  }, [source])

  useEffect(() => {
    let timer = 0
    const reopen = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(reopenInPlace, 500)
    }
    const offs = [
      onEvent('query.invalidated', ({ reason }) => {
        const st = useApp.getState()
        const userDependent =
          !!st.filters || !!st.search.trim() || (!STABLE_SOURCES[st.nav.source.kind] && !(st.nav.source.kind === 'builtin' && st.nav.source.key === 'all'))
        if (reason === 'edit' && !userDependent) tiles.refreshAll()
        else reopen()
      }),
      onEvent('photo.changed', ({ ids }) => tiles.refreshIds(ids)),
      window.ck.on('core.reconnected', reopenInPlace)
    ]
    return () => {
      offs.forEach((o) => o())
      window.clearTimeout(timer)
    }
  }, [])
}
