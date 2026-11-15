import { useEffect, type RefObject } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { useApp } from '../../stores/app'
import { flagCurrent, moveTo, rateCurrent, skipCurrent, unflagCurrent, type CullCtx } from './control'
import type { Point } from './focus'
import { cullKey } from './logic'
import { useCull } from './store'

/** What the culling keys act on; the view keeps it current after every commit. */
export interface CullKeyTarget {
  ctx: CullCtx
  zoomed: boolean
  setZoom(z: Point | null): void
  toggleZoom(): void
}

/** Culling keys (window-level; App.tsx's rating keys only run in browse-like views). */
export function useCullKeys(target: RefObject<CullKeyTarget>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const st = useApp.getState()
      if (st.nav.view !== 'cull' || st.viewerOpen || st.quickLook || st.palette || st.goto || st.shortcuts) return
      const live = target.current
      const c = live.ctx
      const cull = useCull.getState()
      if (cull.finished === c.key) {
        if (e.key === 'Escape') {
          e.preventDefault()
          cull.setFinished(null)
        }
        return
      }
      if (!c.list.length) return
      const hit = cullKey(e.key)
      if (!hit) return
      if (hit.prevent) e.preventDefault()
      const cmd = hit.cmd
      switch (cmd.kind) {
        case 'flag':
          return void flagCurrent(c, cmd.flag)
        case 'skip':
          return skipCurrent(c)
        case 'back':
          return moveTo(c, c.index - 1)
        case 'unflag':
          return void unflagCurrent(c)
        case 'rate':
          return void rateCurrent(c, cmd.rating)
        case 'zoom':
          return live.toggleZoom()
        case 'first':
          return moveTo(c, 0)
        case 'last':
          return moveTo(c, c.list.length - 1)
        case 'open':
          return st.set('viewerOpen', true)
        case 'escape':
          return live.zoomed ? live.setZoom(null) : st.goBack()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target])
}
