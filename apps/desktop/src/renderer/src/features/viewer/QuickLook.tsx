import { useEffect, useRef } from 'react'
import { Maximize2, X } from 'lucide-react'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { useApp } from '../../stores/app'
import { IconButton } from '../../components/ui'
import { PhotoPreview } from './MediaParts'
import { warmAround } from './prefetch'
import { stepNeighbors, useSelectionSteps } from './steps'
import { StepToggle } from './StepToggle'

/**
 * Quick Look (Space in grid / list / timeline): large preview of the focused photo over the browse area, not the
 * full viewer. Keys live in App.tsx: ←/→ step (through the selection when 2+ are selected), Space/Esc close,
 * Enter opens the viewer. Videos play, Live Photos play their motion on LIVE.
 */
export function QuickLook() {
  const focusIndex = useApp((s) => s.focusIndex)
  const total = useApp((s) => s.total)
  useTilesVersion()
  const tile = tiles.get(focusIndex)
  const steps = useSelectionSteps()
  const last = useRef(focusIndex)
  useEffect(() => {
    const dir = focusIndex >= last.current ? 1 : -1
    last.current = focusIndex
    tiles.ensure(focusIndex - 10, focusIndex + 10)
    warmAround(focusIndex, stepNeighbors(dir), null)
  }, [focusIndex])

  const close = () => useApp.getState().set('quickLook', false)
  const open = () => {
    const st = useApp.getState()
    st.set('quickLook', false)
    st.set('viewerOpen', true)
  }
  if (!total) return null
  return (
    <div
      className="fixed inset-x-0 bottom-6 top-10 z-30 flex items-center justify-center bg-black/55 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-label="Quick Look"
        className="flex h-[88%] w-[86%] flex-col overflow-hidden rounded-xl border border-white/10 bg-black shadow-2xl"
      >
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/10 px-3 text-[13px] text-white">
          <div className="min-w-0 flex-1 truncate">
            {tile?.name ?? ''}
            <span className="ml-2 text-white/50 tabular">
              {steps.active ? (steps.ordinal ? `${steps.ordinal} / ${steps.count} selected` : `${steps.count} selected`) : `${focusIndex + 1} / ${total}`}
            </span>
          </div>
          <StepToggle />
          <IconButton label="Open in Viewer (↩)" onClick={open} className="text-white/70">
            <Maximize2 size={14} />
          </IconButton>
          <IconButton label="Close (Space)" onClick={close} className="text-white/70">
            <X size={15} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1">
          <PhotoPreview index={focusIndex} autoPlay onOpen={open} caption={false} />
        </div>
      </div>
    </div>
  )
}
