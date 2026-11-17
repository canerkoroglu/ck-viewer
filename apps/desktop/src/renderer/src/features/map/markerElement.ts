import { t } from '@shared/i18n'
import type { MapItemDTO } from '@shared/contract/geo'
import { thumbUrl } from '../../lib/thumb'
import { cx } from '../../components/ui'
import { abbreviate, circleSize } from './mapModel'

/** DOM element of a photo marker: a thumbnail (with count badge) at high zoom, else a count circle. */
export function markerElement(item: MapItemDTO, thumbs: boolean, onClick: () => void, onHover: (on: boolean) => void): HTMLElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.title = item.count === 1 ? t('map.openPhoto') : t('common.photos', { count: item.count })
  el.dataset.photo = String(item.photoId)
  el.addEventListener('mouseenter', () => onHover(true))
  el.addEventListener('mouseleave', () => onHover(false))
  el.addEventListener('click', (e) => {
    e.stopPropagation()
    onClick()
  })
  if (thumbs) {
    el.className =
      'relative block h-12 w-12 cursor-pointer overflow-visible rounded-md border-2 border-white bg-panel-2 shadow-[0_2px_8px_rgba(0,0,0,0.55)] transition-transform hover:z-10 hover:scale-110'
    const img = document.createElement('img')
    img.src = thumbUrl(item.photoId, 160, item.tv)
    img.alt = ''
    img.draggable = false
    img.className = 'h-full w-full rounded-[4px] object-cover'
    el.appendChild(img)
    if (item.count > 1) {
      const badge = document.createElement('span')
      badge.textContent = abbreviate(item.count)
      badge.className = 'absolute -right-2 -top-2 min-w-5 rounded-full bg-accent px-1 text-center text-[10px] font-semibold leading-5 text-white shadow'
      el.appendChild(badge)
    }
  } else {
    const size = circleSize(item.count)
    el.style.width = `${size}px`
    el.style.height = `${size}px`
    el.className = cx(
      'flex cursor-pointer items-center justify-center rounded-full border-2 border-white/90 bg-accent/85 text-[11px] font-semibold text-white shadow-[0_1px_6px_rgba(0,0,0,0.5)] transition-transform hover:scale-110',
      item.count === 1 && 'bg-accent'
    )
    if (item.count > 1) el.textContent = abbreviate(item.count)
  }
  return el
}
