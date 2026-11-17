import { t, type MessageKey } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { PREVIEW_PANES, TILE_STYLES, useApp, type PreviewPane, type TileStyle } from '../../stores/app'
import { registerPhotoMenu } from '../../components/contextMenu'
import type { FeatureModule } from '../types'
import { ListView } from './ListView'
import { TimelineView } from './Timeline'
import { mountOverlays } from './Overlays'
import { openCompare, startSlideshow, toggleFullscreen } from './actions'
import { useUx, viewerPrefs, zoomBus } from './store'

/** Browsing UX: list + timeline layouts, slideshow, compare, full screen, palette and shortcut sheet overlays. */

const views: FeatureModule['views'] = { list: ListView, timeline: TimelineView }

/** Mod+= / Mod+- zoom the photo surface on top (viewer/compare), otherwise the grid thumbnails. */
function zoom(dir: 1 | -1): void {
  const st = useApp.getState()
  if (st.viewerOpen || useUx.getState().compare) return zoomBus.emit(dir)
  st.set('thumbSize', dir > 0 ? Math.min(420, st.thumbSize + 40) : Math.max(96, st.thumbSize - 40))
}

const STYLE_LABEL: Record<TileStyle, MessageKey> = {
  square: 'viewer.tileStyleToast.square',
  fit: 'viewer.tileStyleToast.fit',
  justified: 'viewer.tileStyleToast.justified',
  masonry: 'viewer.tileStyleToast.masonry'
}
const PANE_LABEL: Record<PreviewPane, MessageKey> = {
  off: 'viewer.paneToast.off',
  right: 'viewer.paneToast.right',
  bottom: 'viewer.paneToast.bottom',
  filmstrip: 'viewer.paneToast.filmstrip'
}

/** Shift+J / View menu: next grid tile style (switches to the grid layout first). */
export function cycleTileStyle(): void {
  const st = useApp.getState()
  const next = TILE_STYLES[(TILE_STYLES.indexOf(st.tileStyle) + 1) % TILE_STYLES.length]
  st.setTileStyle(next)
  if (st.layout !== 'grid' || st.nav.view !== 'browse') st.setLayout('grid')
  st.toast(t(STYLE_LABEL[next]))
}

/** Mod+Alt+P / View menu: off → right → bottom → filmstrip. */
export function cyclePreviewPane(): void {
  const st = useApp.getState()
  const next = PREVIEW_PANES[(PREVIEW_PANES.indexOf(st.previewPane) + 1) % PREVIEW_PANES.length]
  st.set('previewPane', next)
  st.toast(t(PANE_LABEL[next]))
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
    },
    'quick-look': () => {
      const st = useApp.getState()
      if (st.viewerOpen || st.nav.view !== 'browse') return
      st.set('quickLook', !st.quickLook && st.total > 0)
    },
    'tile-style': cycleTileStyle,
    'preview-pane': cyclePreviewPane,
    'step-all': () => {
      const st = useApp.getState()
      st.set('stepAll', !st.stepAll)
      st.toast(t(st.stepAll ? 'viewer.toast.stepsSelection' : 'viewer.toast.stepsAll'))
    }
  },
  init() {
    mountOverlays()
    void rpc('settings.getAll', {})
      .then((s) => (viewerPrefs.autoAdvance = s['viewer.autoAdvance']))
      .catch(logged('viewer.settings'))
    onEvent('settings.changed', (p) => {
      if (p.key === 'viewer.autoAdvance') viewerPrefs.autoAdvance = p.value === true
    })
    registerPhotoMenu({
      items: () => {
        const s = useApp.getState().sel
        const n = s.all ? 0 : s.ids.size
        return [
          ...(n >= 2 && n <= 4 ? [{ id: 'ux:compare', label: t('viewer.photoMenu.compare', { count: n }) }] : []),
          {
            id: 'ux:slideshow',
            label: n >= 2 ? t('viewer.photoMenu.slideshowOf', { count: n }) : t('viewer.photoMenu.startSlideshow'),
            accelerator: 'CmdOrCtrl+Shift+S'
          }
        ]
      },
      run: (id) => {
        if (id === 'ux:compare') return (void openCompare(), true)
        if (id === 'ux:slideshow') return (void startSlideshow(), true)
        return false
      }
    })
  }
}
