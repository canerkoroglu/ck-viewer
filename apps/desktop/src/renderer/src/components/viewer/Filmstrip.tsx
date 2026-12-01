import { useEffect } from 'react'
import { t as tr } from '@shared/i18n'
import { tiles } from '../../lib/tiles'
import { thumbUrl } from '../../lib/thumb'
import { useApp } from '../../stores/app'
import { cx } from '../ui'
import { BestBadge } from '../../features/cull/BestBadge'

/** Thumbnails around the focused photo; with 2+ selected, clicking moves focus without collapsing the selection. */
export function Filmstrip({ index, total, keepSelection }: { index: number; total: number; keepSelection: boolean }) {
  const start = Math.max(0, index - 12)
  const end = Math.min(total, index + 13)
  useEffect(() => tiles.ensure(start, end), [start, end])
  const items: number[] = []
  for (let i = start; i < end; i++) items.push(i)
  return (
    <div
      className="flex h-[72px] shrink-0 items-center justify-center gap-1 overflow-hidden bg-black/90 px-2"
      role="listbox"
      aria-label={tr('viewer.filmstrip')}
    >
      {items.map((i) => {
        const t = tiles.get(i)
        const pick = () => {
          if (!t) return
          const st = useApp.getState()
          if (keepSelection) st.setFocus(i, t.id)
          else st.select(t.id, i, 'single')
        }
        return (
          <button
            key={i}
            role="option"
            aria-selected={i === index}
            aria-label={t?.name ?? tr('viewer.photoN', { n: i + 1 })}
            onClick={pick}
            className={cx('relative h-14 w-14 shrink-0 overflow-hidden rounded-sm', i === index ? 'ring-2 ring-accent' : 'opacity-60 hover:opacity-100')}
          >
            {t && <img src={thumbUrl(t.id, 160, t.tv)} alt="" className="h-full w-full object-cover" draggable={false} />}
            {t?.best && <BestBadge reasons={t.best} compact className="absolute left-0.5 top-0.5" />}
          </button>
        )
      })}
    </div>
  )
}
