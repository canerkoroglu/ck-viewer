import { useEffect, useRef, useState } from 'react'
import type { TileDTO } from '@shared/types'
import { thumbHashUrl, thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { logged } from '../../lib/report'
import { isSelected, useApp } from '../../stores/app'
import { setHoverPhoto, useHover } from '../../lib/hover'
import { PHOTO_DRAG_TYPE } from '../../lib/photoDrag'
import { cx } from '../../components/ui'
import { openInViewer, selectPhoto } from './state'

/** A photo of the map's bottom strip: drag source (onto the map), selection, hover sync with the map and grid. */
export function StripTile({ t }: { t: TileDTO }) {
  const selected = useApp((s) => isSelected(s.sel, t.id))
  // Highlighted when the same photo is hovered on the map (its marker) or in the grid.
  const hovered = useHover((s) => s.photoId === t.id && s.origin !== 'strip')
  const ref = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(false)
  const ph = thumbHashUrl(t.th)
  useEffect(() => {
    if (hovered) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [hovered])
  return (
    <div
      ref={ref}
      draggable
      title={`${t.name} · ${fmtTaken(t.taken, false)}`}
      onDragStart={(e) => {
        const s = useApp.getState().sel
        const ids = !s.all && s.ids.has(t.id) ? [...s.ids] : [t.id]
        e.dataTransfer.setData(PHOTO_DRAG_TYPE, JSON.stringify(ids))
        e.dataTransfer.effectAllowed = 'copyLink'
      }}
      onMouseEnter={() => setHoverPhoto(t.id, 'strip')}
      onMouseLeave={() => setHoverPhoto(null, 'strip')}
      onClick={(e) => void selectPhoto(t.id, e.metaKey || e.ctrlKey).catch(logged('map.strip.select'))}
      onDoubleClick={() => void openInViewer(t.id).catch(logged('map.strip.open'))}
      className={cx('relative h-full w-[132px] shrink-0 overflow-hidden rounded-[3px] bg-panel-2', selected && 'ring-2 ring-accent')}
    >
      {ph && !loaded && <img src={ph} alt="" className="absolute inset-0 h-full w-full object-cover" draggable={false} />}
      <img
        src={thumbUrl(t.id, 320, t.tv)}
        alt=""
        loading="lazy"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className={cx('absolute inset-0 h-full w-full object-cover transition-opacity', loaded ? 'opacity-100' : 'opacity-0')}
      />
      {hovered && <span className="pointer-events-none absolute inset-0 rounded-[3px] border-[3px] border-warn" />}
    </div>
  )
}
