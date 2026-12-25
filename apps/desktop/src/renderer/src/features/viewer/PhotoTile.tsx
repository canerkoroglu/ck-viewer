import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react'
import { CloudOff, Flag, Heart, Play, Star, X } from 'lucide-react'
import type { TileDTO } from '@shared/types'
import { tiles, useTile } from '../../lib/tiles'
import { rgbHex, thumbHashUrl, thumbUrl, tierFor } from '../../lib/thumb'
import { fmtDuration, fmtTaken } from '../../lib/format'
import { native } from '../../lib/rpc'
import { isSelected, useApp, type OverlayMode } from '../../stores/app'
import { LABEL_COLORS, cx } from '../../components/ui'
import { photoContextMenu } from '../../components/contextMenu'
import { PHOTO_DRAG_TYPE } from '../../lib/photoDrag'
import { liveUrl, mediaUrl } from './media'
import { useHover } from '../../lib/hover'
import { StackBadge } from '../cull/StackBadge'
import { BestBadge } from '../cull/BestBadge'

/** Shared click/drag/context handling for photo tiles and rows (grid, list, timeline, filmstrip). */
export function usePhotoHandlers(id: number, index: number) {
  const onClick = useCallback(
    (e: MouseEvent) => {
      const st = useApp.getState()
      if (e.shiftKey && st.sel.anchor !== null) {
        const a = Math.min(st.sel.anchor, index)
        const b = Math.max(st.sel.anchor, index)
        const ids: number[] = []
        for (let i = a; i <= b; i++) {
          const x = tiles.get(i)
          if (x) ids.push(x.id)
        }
        st.select(id, index, 'range', ids)
      } else st.select(id, index, e.metaKey || e.ctrlKey ? 'toggle' : 'single')
    },
    [id, index]
  )
  const onDoubleClick = useCallback(() => {
    const st = useApp.getState()
    st.select(id, index, 'single')
    st.set('quickLook', false)
    st.set('viewerOpen', true)
  }, [id, index])
  const onContextMenu = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      const st = useApp.getState()
      if (!isSelected(st.sel, id)) st.select(id, index, 'single')
      void photoContextMenu()
    },
    [id, index]
  )
  const onDragStart = useCallback(
    (e: DragEvent) => {
      const st = useApp.getState()
      if (!isSelected(st.sel, id)) st.select(id, index, 'single')
      const s = useApp.getState().sel
      const ids = s.all ? [id] : [...s.ids]
      if (e.altKey) {
        // ⌥-drag: hand the original files to the OS (Finder, other apps); ⌥⇧-drag: resized JPEG copies.
        e.preventDefault()
        void native('drag.start', { ids, resized: e.shiftKey })
        return
      }
      e.dataTransfer.setData(PHOTO_DRAG_TYPE, JSON.stringify(ids))
      e.dataTransfer.effectAllowed = 'copyLink'
    },
    [id, index]
  )
  return { onClick, onDoubleClick, onContextMenu, onDragStart, draggable: true }
}

/**
 * Tile for a query index: waits for the window cache, reads selection/focus, overlay preferences and cross-view hover.
 * With `x` and `y` it is placed absolutely (numbers, not a style object: scrolling renders the parent on every frame,
 * and equal props let the tiles that stay skip it).
 */
export const TileSlot = memo(function TileSlot({
  index,
  size,
  height,
  square,
  x,
  y
}: {
  index: number
  size: number
  height?: number
  square: boolean
  x?: number
  y?: number
}) {
  const t = useTile(index)
  const style = useMemo((): CSSProperties | undefined => (x === undefined ? undefined : { position: 'absolute', left: x, top: y }), [x, y])
  const selected = useApp((s) => (t ? isSelected(s.sel, t.id) : false))
  const focused = useApp((s) => s.focusIndex === index)
  const overlays = useApp((s) => s.tileOverlays)
  const showName = useApp((s) => s.showNames)
  const scrub = useApp((s) => s.hoverScrub)
  // Map → grid hover sync: highlight the photo hovered on another surface (the grid publishes its own hover).
  const hovered = useHover((s) => t !== undefined && s.photoId === t.id && s.origin !== null && s.origin !== 'grid')
  const h = height ?? size
  if (!t) return <div style={{ width: size, height: h, ...style }} className="shrink-0 rounded-[3px] bg-panel-2/60" />
  return (
    <PhotoTile
      t={t}
      index={index}
      w={size}
      h={h}
      cover={square}
      selected={selected}
      focused={focused}
      hovered={hovered}
      overlays={overlays}
      showName={showName}
      scrub={scrub}
      style={style}
    />
  )
})

const SCRUB_DELAY_MS = 600

/** Thumbnail tile: ThumbHash placeholder → viewport-tier thumbnail, overlays (always / hover / never), hover scrub. */
export const PhotoTile = memo(function PhotoTile({
  t,
  index,
  w,
  h,
  cover,
  selected,
  focused,
  hovered = false,
  overlays,
  showName,
  scrub,
  style
}: {
  t: TileDTO
  index: number
  w: number
  h: number
  /** object-cover (cropped) vs object-contain (letterboxed). */
  cover: boolean
  selected: boolean
  focused: boolean
  /** Hovered on another surface (map pin, filmstrip). */
  hovered?: boolean
  overlays: OverlayMode
  showName: boolean
  scrub: boolean
  style?: CSSProperties
}) {
  const placeholder = thumbHashUrl(t.th)
  const src = thumbUrl(t.id, tierFor(Math.max(w, h)), t.tv)
  // Keyed by src: a cached image can fire `load` before effects run, so a reset-on-change effect would hide it forever.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const loaded = loadedSrc === src
  const handlers = usePhotoHandlers(t.id, index)
  const motion = scrub && !t.off && (t.mt === 'video' || t.live === true)
  const [playing, setPlaying] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const fitClass = cover ? 'object-cover' : 'object-contain'
  const overlayClass = overlays === 'never' ? 'hidden' : overlays === 'hover' ? 'opacity-0 transition-opacity group-hover:opacity-100' : ''
  return (
    // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the grid container (#ck-grid, tabIndex 0) owns keyboard focus and moves the focused cell; cells stay out of the tab order
    <div
      data-photo-id={t.id}
      role="gridcell"
      aria-selected={selected}
      aria-label={`${t.name}, ${fmtTaken(t.taken, false)}${t.rating ? `, ${t.rating} stars` : ''}`}
      {...handlers}
      onMouseEnter={
        motion
          ? () => {
              window.clearTimeout(timer.current)
              timer.current = window.setTimeout(() => setPlaying(true), SCRUB_DELAY_MS)
            }
          : undefined
      }
      onMouseLeave={
        motion
          ? () => {
              window.clearTimeout(timer.current)
              setPlaying(false)
            }
          : undefined
      }
      className={cx(
        'group relative shrink-0 overflow-hidden rounded-[3px]',
        selected
          ? 'ring-2 ring-accent ring-offset-1 ring-offset-bg'
          : hovered
            ? 'ring-2 ring-warn ring-offset-1 ring-offset-bg'
            : focused
              ? 'ring-1 ring-fg/50'
              : ''
      )}
      style={{ width: w, height: h, background: rgbHex(t.rgb) ?? 'var(--ck-panel-2)', ...style }}
    >
      {placeholder && !loaded && <img src={placeholder} alt="" className={cx('absolute inset-0 h-full w-full', fitClass)} draggable={false} />}
      <img
        src={src}
        alt=""
        decoding="async"
        loading="lazy"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        className={cx(
          'absolute inset-0 h-full w-full transition-opacity duration-150',
          fitClass,
          loaded ? 'opacity-100' : 'opacity-0',
          t.off && 'grayscale opacity-60'
        )}
      />
      {playing && (
        <video
          src={t.mt === 'video' ? mediaUrl(t.id) : liveUrl(t.id)}
          muted
          autoPlay
          loop
          playsInline
          onError={() => setPlaying(false)}
          className={cx('pointer-events-none absolute inset-0 h-full w-full', fitClass)}
        />
      )}
      {t.stackOpen && <div className={cx('pointer-events-none absolute inset-0 rounded-[3px] border-2 border-accent/70', !t.stackHead && 'bg-accent/20')} />}
      <div className={overlayClass}>
        <StackBadge t={t} />
        {/* Suggested best shot: on members of an open stack (a collapsed head tile shows the cover only). */}
        {t.best && (t.stackOpen || !t.stackHead) && <BestBadge reasons={t.best} className={cx('absolute left-1 z-10', t.stackHead ? 'top-[24px]' : 'top-1')} />}
        {showName && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-9 bg-gradient-to-t from-black/60 to-transparent" />}
        {t.label && <div className="absolute inset-x-0 bottom-0 h-[3px]" style={{ background: LABEL_COLORS[t.label] }} />}
        <div className="pointer-events-none absolute inset-x-0 bottom-[3px] flex items-end justify-between gap-1 px-1.5 pb-1 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
          <div className="flex min-w-0 flex-col gap-0.5">
            {t.rating > 0 && (
              <div className="flex items-center gap-0.5">
                {Array.from({ length: t.rating }, (_, i) => (
                  <Star key={i} size={10} fill="#f5c518" stroke="#f5c518" />
                ))}
              </div>
            )}
            {t.cl && <div className="truncate text-[10px] leading-tight opacity-80">{t.cl.join(' · ')}</div>}
            {showName && <div className="truncate text-[11px] leading-tight">{t.name}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {t.flag === 'pick' && <Flag size={11} fill="white" />}
            {t.flag === 'reject' && <X size={13} strokeWidth={3} className="text-err" />}
            {t.fav && <Heart size={11} fill="#ff375f" stroke="#ff375f" />}
          </div>
        </div>
        <div className="pointer-events-none absolute right-1 top-1 flex gap-1">
          {t.off && <CloudOff size={13} className="text-white drop-shadow" />}
          {t.mt === 'video' && (
            <span className="flex items-center gap-0.5 rounded bg-black/60 px-1 text-[10px] text-white">
              <Play size={9} fill="white" />
              {fmtDuration(t.dur)}
            </span>
          )}
          {t.live === true && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold tracking-wide text-white">LIVE</span>}
          {t.mt === 'raw' && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">RAW</span>}
          {(t.fmt === 'heic' || t.fmt === 'heif') && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">HEIC</span>}
          {t.score !== undefined && <span className="rounded bg-accent px-1 text-[9px] font-semibold text-white">{Math.round(t.score * 100)}%</span>}
        </div>
      </div>
    </div>
  )
})
