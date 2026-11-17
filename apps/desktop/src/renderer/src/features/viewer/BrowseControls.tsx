import { Columns2, Grid2x2, LayoutDashboard, LayoutPanelLeft, PanelBottom, PanelRight, PanelTop, Square, StretchHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import { t, type MessageKey } from '@shared/i18n'
import { native } from '../../lib/rpc'
import { PREVIEW_PANES, TILE_STYLES, useApp, type OverlayMode, type PreviewPane, type TileStyle } from '../../stores/app'
import { IconButton, cx } from '../../components/ui'

/** Toolbar / status-bar controls for grid tile styles, tile overlays and the browse preview pane. */

const STYLES: Record<TileStyle, { label: MessageKey; icon: ReactNode }> = {
  square: { label: 'viewer.browse.styles.square', icon: <Grid2x2 size={13} /> },
  fit: { label: 'viewer.browse.styles.fit', icon: <Square size={13} /> },
  justified: { label: 'viewer.browse.styles.justified', icon: <StretchHorizontal size={13} /> },
  masonry: { label: 'viewer.browse.styles.masonry', icon: <Columns2 size={13} /> }
}

const PANES: Record<PreviewPane, { label: MessageKey; icon: ReactNode }> = {
  off: { label: 'viewer.browse.panes.off', icon: <LayoutDashboard size={15} /> },
  right: { label: 'viewer.browse.panes.right', icon: <PanelRight size={15} /> },
  bottom: { label: 'viewer.browse.panes.bottom', icon: <PanelBottom size={15} /> },
  filmstrip: { label: 'viewer.browse.panes.filmstrip', icon: <PanelTop size={15} /> }
}

const OVERLAYS: Record<OverlayMode, MessageKey> = {
  always: 'viewer.browse.overlays.always',
  hover: 'viewer.browse.overlays.hover',
  never: 'viewer.browse.overlays.never'
}
const OVERLAY_MODES: OverlayMode[] = ['always', 'hover', 'never']

/** Tile style + overlay options menu (toolbar). */
export function TileStyleButton() {
  const style = useApp((s) => s.tileStyle)
  const browseGrid = useApp((s) => s.nav.view === 'browse' && s.layout === 'grid')
  const open = async () => {
    const st = useApp.getState()
    const r = await native('menu.popup', {
      items: [
        ...TILE_STYLES.map((k) => ({ id: `style:${k}`, label: t(STYLES[k].label), type: 'checkbox' as const, checked: st.tileStyle === k })),
        { type: 'separator' },
        {
          label: t('viewer.browse.showOverlays'),
          submenu: OVERLAY_MODES.map((k) => ({
            id: `ov:${k}`,
            label: t(OVERLAYS[k]),
            type: 'checkbox' as const,
            checked: st.tileOverlays === k
          }))
        },
        { id: 'names', label: t('viewer.browse.showNames'), type: 'checkbox', checked: st.showNames },
        { id: 'scrub', label: t('viewer.browse.hoverScrub'), type: 'checkbox', checked: st.hoverScrub }
      ]
    })
    if (!r) return
    const pickedStyle = TILE_STYLES.find((k) => r === `style:${k}`)
    const overlay = OVERLAY_MODES.find((k) => r === `ov:${k}`)
    if (pickedStyle) {
      st.setTileStyle(pickedStyle)
      if (!browseGrid) st.setLayout('grid')
    } else if (overlay) st.set('tileOverlays', overlay)
    else if (r === 'names') st.set('showNames', !st.showNames)
    else if (r === 'scrub') st.set('hoverScrub', !st.hoverScrub)
  }
  return (
    <IconButton
      label={t('viewer.browse.tileStyleButton', { style: t(STYLES[style].label) })}
      onClick={() => void open()}
      active={browseGrid && style !== 'square'}
    >
      {STYLES[style].icon}
    </IconButton>
  )
}

/** Preview pane layout menu (toolbar). */
export function PreviewPaneButton() {
  const pane = useApp((s) => s.previewPane)
  const open = async () => {
    const st = useApp.getState()
    const r = await native('menu.popup', {
      items: PREVIEW_PANES.map((k) => ({ id: k, label: t(PANES[k].label), type: 'checkbox' as const, checked: st.previewPane === k }))
    })
    const next = PREVIEW_PANES.find((k) => k === r)
    if (next) st.set('previewPane', next)
  }
  return (
    <IconButton label={t('viewer.browse.preview', { pane: t(PANES[pane].label) })} onClick={() => void open()} active={pane !== 'off'}>
      {pane === 'off' ? <LayoutPanelLeft size={15} /> : PANES[pane].icon}
    </IconButton>
  )
}

/** Compact tile-style switcher (status bar). */
export function TileStyleSegment() {
  const style = useApp((s) => s.tileStyle)
  return (
    <div role="radiogroup" aria-label={t('viewer.browse.tileStyle')} className="flex items-center rounded border border-line">
      {TILE_STYLES.map((k) => (
        <button
          key={k}
          role="radio"
          aria-checked={style === k}
          aria-label={t(STYLES[k].label)}
          title={t('viewer.browse.tileStyleCycles', { style: t(STYLES[k].label) })}
          onClick={() => {
            const st = useApp.getState()
            st.setTileStyle(k)
            if (st.layout !== 'grid' || st.nav.view !== 'browse') st.setLayout('grid')
          }}
          className={cx('flex h-4 w-5 items-center justify-center', style === k ? 'bg-elev text-fg' : 'text-faint hover:text-fg')}
        >
          {STYLES[k].icon}
        </button>
      ))}
    </div>
  )
}
