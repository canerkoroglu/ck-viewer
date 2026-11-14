import { memo, useCallback, useEffect, useState, type DragEvent, type MouseEvent } from 'react'
import { CloudOff, Flag, Heart, Play, Star, X } from 'lucide-react'
import type { TileDTO } from '@shared/types'
import { tiles } from '../../lib/tiles'
import { rgbHex, thumbHashUrl, thumbUrl, tierFor } from '../../lib/thumb'
import { fmtDuration, fmtTaken } from '../../lib/format'
import { native } from '../../lib/rpc'
import { isSelected, useApp } from '../../stores/app'
import { LABEL_COLORS, cx } from '../../components/ui'
import { photoContextMenu } from '../../components/contextMenu'
import { PHOTO_DRAG_TYPE } from '../../components/Grid'

/** Shared click/drag/context handling for photo rows and tiles outside the grid (list, timeline). */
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
        e.preventDefault()
        void native('drag.start', { ids })
        return
      }
      e.dataTransfer.setData(PHOTO_DRAG_TYPE, JSON.stringify(ids))
      e.dataTransfer.effectAllowed = 'copyLink'
    },
    [id, index]
  )
  return { onClick, onDoubleClick, onContextMenu, onDragStart, draggable: true }
}

export function TileSlot({ index, size, square }: { index: number; size: number; square: boolean }) {
  const t = tiles.get(index)
  const selected = useApp((s) => (t ? isSelected(s.sel, t.id) : false))
  const focused = useApp((s) => s.focusIndex === index)
  if (!t) return <div style={{ width: size, height: size }} className="shrink-0 rounded-[3px] bg-panel-2/60" />
  return <PhotoTile t={t} index={index} size={size} square={square} selected={selected} focused={focused} />
}

/** Thumbnail tile (same rendering as components/Grid.tsx tiles). */
export const PhotoTile = memo(function PhotoTile({
  t,
  index,
  size,
  square,
  selected,
  focused
}: {
  t: TileDTO
  index: number
  size: number
  square: boolean
  selected: boolean
  focused: boolean
}) {
  const placeholder = thumbHashUrl(t.th)
  const src = thumbUrl(t.id, tierFor(size), t.tv)
  // Keyed by src: a cached image can fire `load` before effects run, so a reset-on-change effect would hide it forever.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const loaded = loadedSrc === src
  const h = usePhotoHandlers(t.id, index)
  return (
    <div
      role="gridcell"
      aria-selected={selected}
      aria-label={`${t.name}, ${fmtTaken(t.taken, false)}${t.rating ? `, ${t.rating} stars` : ''}`}
      {...h}
      className={cx(
        'group relative shrink-0 overflow-hidden rounded-[3px]',
        selected ? 'ring-2 ring-accent ring-offset-1 ring-offset-bg' : focused ? 'ring-1 ring-fg/50' : ''
      )}
      style={{ width: size, height: size, background: rgbHex(t.rgb) ?? 'var(--ck-panel-2)' }}
    >
      {placeholder && !loaded && <img src={placeholder} alt="" className={cx('absolute inset-0 h-full w-full', square ? 'object-cover' : 'object-contain')} draggable={false} />}
      <img
        src={src}
        alt=""
        decoding="async"
        loading="lazy"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        className={cx(
          'absolute inset-0 h-full w-full transition-opacity duration-150',
          square ? 'object-cover' : 'object-contain',
          loaded ? 'opacity-100' : 'opacity-0',
          t.off && 'grayscale opacity-60'
        )}
      />
      {t.label && <div className="absolute inset-x-0 bottom-0 h-[3px]" style={{ background: LABEL_COLORS[t.label] }} />}
      <div className="pointer-events-none absolute inset-x-0 bottom-[3px] flex items-end justify-between px-1.5 pb-1 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
        <div className="flex items-center gap-0.5">
          {t.rating > 0 && Array.from({ length: t.rating }, (_, i) => <Star key={i} size={10} fill="#f5c518" stroke="#f5c518" />)}
        </div>
        <div className="flex items-center gap-1">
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
        {t.mt === 'raw' && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">RAW</span>}
        {(t.fmt === 'heic' || t.fmt === 'heif') && <span className="rounded bg-black/60 px-1 text-[9px] font-semibold text-white">HEIC</span>}
      </div>
    </div>
  )
})
