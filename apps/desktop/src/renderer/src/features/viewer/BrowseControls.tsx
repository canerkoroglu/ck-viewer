import { Columns2, Grid2x2, LayoutDashboard, LayoutPanelLeft, PanelBottom, PanelRight, PanelTop, Square, StretchHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import { native } from '../../lib/rpc'
import { PREVIEW_PANES, TILE_STYLES, useApp, type OverlayMode, type PreviewPane, type TileStyle } from '../../stores/app'
import { IconButton, cx } from '../../components/ui'

/** Toolbar / status-bar controls for grid tile styles, tile overlays and the browse preview pane. */

const STYLES: Record<TileStyle, { label: string; icon: ReactNode }> = {
  square: { label: 'Square', icon: <Grid2x2 size={13} /> },
  fit: { label: 'Fit', icon: <Square size={13} /> },
  justified: { label: 'Justified rows', icon: <StretchHorizontal size={13} /> },
  masonry: { label: 'Masonry', icon: <Columns2 size={13} /> }
}

const PANES: Record<PreviewPane, { label: string; icon: ReactNode }> = {
  off: { label: 'No preview pane', icon: <LayoutDashboard size={15} /> },
  right: { label: 'Preview on the right', icon: <PanelRight size={15} /> },
  bottom: { label: 'Preview at the bottom', icon: <PanelBottom size={15} /> },
  filmstrip: { label: 'Filmstrip', icon: <PanelTop size={15} /> }
}

const OVERLAYS: Record<OverlayMode, string> = { always: 'Always', hover: 'On Hover', never: 'Never' }
const OVERLAY_MODES: OverlayMode[] = ['always', 'hover', 'never']

/** Tile style + overlay options menu (toolbar). */
export function TileStyleButton() {
  const style = useApp((s) => s.tileStyle)
  const browseGrid = useApp((s) => s.nav.view === 'browse' && s.layout === 'grid')
  const open = async () => {
    const st = useApp.getState()
    const r = await native('menu.popup', {
      items: [
        ...TILE_STYLES.map((k) => ({ id: `style:${k}`, label: STYLES[k].label, type: 'checkbox' as const, checked: st.tileStyle === k })),
        { type: 'separator' },
        {
          label: 'Show Overlays',
          submenu: OVERLAY_MODES.map((k) => ({
            id: `ov:${k}`,
            label: OVERLAYS[k],
            type: 'checkbox' as const,
            checked: st.tileOverlays === k
          }))
        },
        { id: 'names', label: 'Show File Names', type: 'checkbox', checked: st.showNames },
        { id: 'scrub', label: 'Play Videos and Live Photos on Hover', type: 'checkbox', checked: st.hoverScrub }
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
    <IconButton label={`Tile style: ${STYLES[style].label} (⇧J)`} onClick={() => void open()} active={browseGrid && style !== 'square'}>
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
      items: PREVIEW_PANES.map((k) => ({ id: k, label: PANES[k].label, type: 'checkbox' as const, checked: st.previewPane === k }))
    })
    const next = PREVIEW_PANES.find((k) => k === r)
    if (next) st.set('previewPane', next)
  }
  return (
    <IconButton label={`Preview: ${PANES[pane].label} (⌘⌥P)`} onClick={() => void open()} active={pane !== 'off'}>
      {pane === 'off' ? <LayoutPanelLeft size={15} /> : PANES[pane].icon}
    </IconButton>
  )
}

/** Compact tile-style switcher (status bar). */
export function TileStyleSegment() {
  const style = useApp((s) => s.tileStyle)
  return (
    <div role="radiogroup" aria-label="Tile style" className="flex items-center rounded border border-line">
      {TILE_STYLES.map((k) => (
        <button
          key={k}
          role="radio"
          aria-checked={style === k}
          aria-label={STYLES[k].label}
          title={`${STYLES[k].label} (⇧J cycles)`}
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
