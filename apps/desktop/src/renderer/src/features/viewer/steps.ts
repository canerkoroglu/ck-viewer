import { useEffect } from 'react'
import { create } from 'zustand'
import { rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { tiles } from '../../lib/tiles'
import { selectionCount, useApp } from '../../stores/app'
import { stepIndex, stepOrdinal, stepsSelection } from '../goto/logic'

/**
 * Viewer / Quick Look stepping (←/→): with 2+ photos selected, step through the selection only (query order),
 * keeping the selection intact; `stepAll` (Mod+Shift+A) steps through the whole view instead.
 * Explicit selections resolve to sorted query positions once per (query, selection) via `library.queryPositions`.
 */

interface Steps {
  queryId: string | null
  ids: Set<number> | null
  positions: number[]
  idsAt: number[]
}

const useSteps = create<Steps>(() => ({ queryId: null, ids: null, positions: [], idsAt: [] }))

/** Keep the selection's positions current while a stepping surface (viewer, Quick Look) is mounted. */
export function useSelectionSteps(): { active: boolean; ordinal: number; count: number } {
  const queryId = useApp((s) => s.queryId)
  const sel = useApp((s) => s.sel)
  const stepAll = useApp((s) => s.stepAll)
  const focusIndex = useApp((s) => s.focusIndex)
  const count = useApp(selectionCount)
  const steps = useSteps()
  const active = stepsSelection(count, stepAll)
  const explicit = active && !sel.all
  useEffect(() => {
    if (!explicit || !queryId) return
    const cur = useSteps.getState()
    if (cur.queryId === queryId && cur.ids === sel.ids) return
    const ids = sel.ids
    void rpc('library.queryPositions', { queryId, ids: [...ids] })
      .then((r) => useSteps.setState({ queryId, ids, positions: r.positions, idsAt: r.ids }))
      .catch(logged('viewer.steps'))
  }, [explicit, queryId, sel.ids])
  const ready = explicit && steps.queryId === queryId && steps.ids === sel.ids
  return { active, ordinal: ready ? stepOrdinal(steps.positions, focusIndex) : 0, count }
}

/** Move the focus by `delta` (±1, ±1e9 for Home/End) following the stepping mode. */
export function stepFocus(delta: number): void {
  const st = useApp.getState()
  if (!st.total) return
  const count = selectionCount(st)
  if (stepsSelection(count, st.stepAll)) {
    if (st.sel.all) {
      // All-but-excluded: walk past excluded photos (unknown tiles count as selected).
      const dir = delta > 0 ? 1 : -1
      let i = Math.abs(delta) >= st.total ? (dir > 0 ? st.total - 1 : 0) : Math.max(0, Math.min(st.total - 1, st.focusIndex + delta))
      tiles.ensure(i - 50, i + 50)
      for (let guard = 0; guard < 2000 && i >= 0 && i < st.total; guard++) {
        const t = tiles.get(i)
        if (!t || !st.sel.exclude.has(t.id)) break
        i += Math.abs(delta) >= st.total ? -dir : dir
      }
      i = Math.max(0, Math.min(st.total - 1, i))
      return st.setFocus(i, tiles.get(i)?.id ?? null)
    }
    const s = useSteps.getState()
    if (s.queryId === st.queryId && s.ids === st.sel.ids && s.positions.length) {
      const next = stepIndex(s.positions, st.focusIndex, delta)
      const k = s.positions.indexOf(next)
      tiles.ensure(next - 10, next + 10)
      return st.setFocus(next, s.idsAt[k] ?? tiles.get(next)?.id ?? null)
    }
    return // positions still loading
  }
  const i = Math.max(0, Math.min(st.total - 1, st.focusIndex + delta))
  tiles.ensure(i - 5, i + 5)
  const t = tiles.get(i)
  if (!t) return
  // 2+ selected but stepping through all: keep the selection, move focus only.
  if (count >= 2) st.setFocus(i, t.id)
  else st.select(t.id, i, 'single')
}

/** Query indices the next two steps in direction `dir` (and one behind) will show, following the stepping mode. */
export function stepNeighbors(dir: 1 | -1): number[] {
  const st = useApp.getState()
  const at = st.focusIndex
  const s = useSteps.getState()
  const ready = stepsSelection(selectionCount(st), st.stepAll) && !st.sel.all && s.queryId === st.queryId && s.ids === st.sel.ids && s.positions.length > 0
  const step = (from: number, d: number) => (ready ? stepIndex(s.positions, from, d) : from + d)
  const a = step(at, dir)
  const out = [a, step(a, dir), step(at, -dir)]
  return out.filter((i, k) => i >= 0 && i < st.total && i !== at && out.indexOf(i) === k)
}
