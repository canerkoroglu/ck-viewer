import type { Source } from '@shared/query'
import { t } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { selectedIds } from '../../lib/actions'
import { selectionCount, useApp } from '../../stores/app'

/** Largest list snapshotted for a culling session (the `ids` source limit); bigger queries cull live. */
const SNAPSHOT_MAX = 100000

/**
 * Enter culling mode for a stack, the selection (2+), or the current query. Selection and query are snapshotted
 * as an `ids` source so flagging never reshuffles the list (e.g. culling "Unflagged"); collapsed stacks stay
 * collapsed (cull a stack's frames with "Cull This Stack").
 */
export async function startCull(stackId?: number): Promise<void> {
  const st = useApp.getState()
  try {
    if (stackId !== undefined) return st.go({ view: 'cull', source: { kind: 'stack', id: stackId }, label: t('cull.navStack') })
    let source: Source = st.nav.source
    let label = st.queryLabel ?? st.nav.label
    const n = selectionCount(st)
    if (n >= 2) {
      const ids = await selectedIds(SNAPSHOT_MAX)
      source = { kind: 'ids', ids, label: t('common.selected', { count: ids.length }) }
      label = t('common.selected', { count: ids.length })
    } else if (st.queryId && st.total > 0 && st.total <= SNAPSHOT_MAX && st.nav.source.kind !== 'ids' && st.nav.source.kind !== 'stack') {
      const ids = await rpc('query.ids', { queryId: st.queryId })
      source = { kind: 'ids', ids, label }
    }
    useApp.getState().go({ view: 'cull', source, label })
  } catch (e) {
    toastError(e, 'cull.start')
  }
}
