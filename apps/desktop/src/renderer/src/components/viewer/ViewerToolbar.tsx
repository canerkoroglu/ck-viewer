import { Expand, Info, Map as MapIcon, Presentation, Search, SquareDashed, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { isMac } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { IconButton, Stars } from '../ui'
import type { InfoMode } from '../../features/viewer/logic'
import { startSlideshow, toggleFullscreen } from '../../features/viewer/actions'
import { StepToggle } from '../../features/viewer/StepToggle'
import { BG_LABEL, type Background } from './logic'

/** Viewer title bar: name, position, RAW badge, rating, zoom presets, loupe, background, slideshow, mini-map, info, full screen. */
export function ViewerToolbar(p: {
  name: string
  counter: string
  badge: { label: string; title: string } | null
  rating: number
  /** Still-image controls (zoom, loupe, background); hidden for videos. */
  still: boolean
  zoomLabel: string
  onZoomPresets: () => void
  loupeZoom: number
  loupeOn: boolean
  onToggleLoupe: () => void
  bg: Background
  onNextBg: () => void
  info: InfoMode
  onNextInfo: () => void
  miniMap: boolean
  /** The photo has a location (the mini-map shows only then). */
  located: boolean
  onToggleMiniMap: () => void
}) {
  return (
    <div className="drag flex h-10 shrink-0 items-center gap-2 bg-black/80 px-3 pl-[80px]">
      {/* Title text is part of the drag area: the window moves from anywhere on this bar but its controls. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
        <span className="truncate">{p.name}</span>
        <span className="shrink-0 text-white/50 tabular">· {p.counter}</span>
        {p.badge && (
          <span title={p.badge.title} className="shrink-0 rounded bg-white/15 px-1.5 py-px text-[10px] font-semibold tracking-wide text-white/85">
            {p.badge.label}
          </span>
        )}
      </div>
      <div className="no-drag">
        <Stars value={p.rating} />
      </div>
      <StepToggle />
      {p.still && (
        <>
          <button
            onClick={p.onZoomPresets}
            aria-label={t('viewer.toolbar.zoomPresets')}
            title={t('viewer.toolbar.zoomPresetsTitle')}
            className="no-drag h-7 min-w-[52px] rounded-md px-2 text-[12px] text-white/75 tabular hover:bg-white/10"
          >
            {p.zoomLabel}
          </button>
          <IconButton
            label={t('viewer.toolbar.loupe', { percent: Math.round(p.loupeZoom * 100) })}
            active={p.loupeOn}
            onClick={p.onToggleLoupe}
            className="text-white/70"
          >
            <Search size={15} />
          </IconButton>
          <IconButton label={t('viewer.toolbar.background', { name: t(BG_LABEL[p.bg]) })} onClick={p.onNextBg} className="text-white/70">
            <SquareDashed size={15} />
          </IconButton>
        </>
      )}
      <IconButton label={t('viewer.toolbar.slideshow')} onClick={() => void startSlideshow()} className="text-white/70">
        <Presentation size={15} />
      </IconButton>
      <IconButton
        label={t(p.located ? 'viewer.toolbar.miniMap' : 'viewer.toolbar.miniMapNoLocation')}
        active={p.miniMap}
        onClick={p.onToggleMiniMap}
        className={p.located ? 'text-white/70' : 'text-white/35'}
      >
        <MapIcon size={15} />
      </IconButton>
      <IconButton label={t('viewer.toolbar.info', { mode: p.info })} active={p.info !== 'none'} onClick={p.onNextInfo} className="text-white/70">
        <Info size={15} />
      </IconButton>
      <IconButton label={t(isMac ? 'viewer.toolbar.fullScreenMac' : 'viewer.toolbar.fullScreenOther')} onClick={toggleFullscreen} className="text-white/70">
        <Expand size={15} />
      </IconButton>
      <IconButton label={t('viewer.toolbar.closeEsc')} onClick={() => useApp.getState().set('viewerOpen', false)} className="text-white/70">
        <X size={16} />
      </IconButton>
    </div>
  )
}
