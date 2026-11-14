import type { ComponentType } from 'react'
import { onEvent, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { registerPhotoMenu } from '../../components/contextMenu'
import type { FeatureModule } from '../types'
import { ListView } from './ListView'
import { TimelineView } from './Timeline'
import { mountOverlays } from './Overlays'
import { openCompare, startSlideshow, toggleFullscreen } from './actions'
import { useUx, viewerPrefs, zoomBus } from './store'

/** Browsing UX: list + timeline layouts, slideshow, compare, full screen, palette and shortcut sheet overlays. */

// Layout keys ('list', 'timeline') are looked up through the same views registry as View keys.
const views: Record<string, ComponentType> = { list: ListView, timeline: TimelineView }

/** Mod+= / Mod+- zoom the photo surface on top (viewer/compare), otherwise the grid thumbnails. */
function zoom(dir: 1 | -1): void {
  const st = useApp.getState()
  if (st.viewerOpen || useUx.getState().compare) return zoomBus.emit(dir)
  st.set('thumbSize', dir > 0 ? Math.min(420, st.thumbSize + 40) : Math.max(96, st.thumbSize - 40))
}

export const feature: FeatureModule = {
  id: 'viewer',
  views,
  commands: {
    slideshow: () => (useUx.getState().slideshow ? useUx.getState().set('slideshow', null) : void startSlideshow()),
    compare: () => void openCompare(),
    'zoom-in': () => zoom(1),
    'zoom-out': () => zoom(-1),
    'toggle-fullscreen': toggleFullscreen,
    'open-viewer': () => {
      const st = useApp.getState()
      if (st.total) st.set('viewerOpen', true)
    }
  },
  init() {
    mountOverlays()
    void rpc('settings.getAll', {})
      .then((s) => (viewerPrefs.autoAdvance = s['viewer.autoAdvance']))
      .catch(() => undefined)
    onEvent('settings.changed', (p) => {
      if (p.key === 'viewer.autoAdvance') viewerPrefs.autoAdvance = p.value === true
    })
    registerPhotoMenu({
      items: () => {
        const s = useApp.getState().sel
        const n = s.all ? 0 : s.ids.size
        return [
          ...(n >= 2 && n <= 4 ? [{ id: 'ux:compare', label: `Compare ${n} Photos` }] : []),
          { id: 'ux:slideshow', label: n >= 2 ? `Slideshow of ${n} Photos` : 'Start Slideshow', accelerator: 'CmdOrCtrl+Shift+S' }
        ]
      },
      run: (id) => {
        if (id === 'ux:compare') return void openCompare(), true
        if (id === 'ux:slideshow') return void startSlideshow(), true
        return false
      }
    })
  }
}
