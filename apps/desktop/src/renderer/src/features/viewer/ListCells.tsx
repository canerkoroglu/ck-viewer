import type { ReactNode } from 'react'
import { t as tr } from '@shared/i18n'
import { CloudOff, Flag, Star, X } from 'lucide-react'
import type { TileDTO } from '@shared/types'
import type { RowDetailDTO } from '@shared/contract'
import { thumbUrl } from '../../lib/thumb'
import { fmtBytes, fmtExposure, fmtTaken } from '../../lib/format'
import { LABEL_COLORS, cx } from '../../components/ui'
import { cameraOf, typeOf, type ColId } from './listColumns'

/** Content of one list-view cell (`d` = row details, loaded lazily for the detail columns). */
export function cell(col: ColId, t: TileDTO, d: RowDetailDTO | undefined): ReactNode {
  switch (col) {
    case 'thumb':
      return (
        <img
          src={thumbUrl(t.id, 160, t.tv)}
          alt=""
          draggable={false}
          loading="lazy"
          className={cx('h-6 w-8 rounded-[2px] object-cover', t.off && 'grayscale opacity-60')}
        />
      )
    case 'name':
      return (
        <span className="flex min-w-0 items-center gap-1">
          {t.off && <CloudOff size={12} className="shrink-0 text-faint" aria-label={tr('viewer.list.originalUnavailable')} />}
          <span className="truncate">{t.name}</span>
        </span>
      )
    case 'taken':
      return fmtTaken(t.taken)
    case 'rating':
      return t.rating ? (
        <span className="flex gap-px text-[#f5c518]" aria-label={tr('viewer.list.stars', { count: t.rating })}>
          {Array.from({ length: t.rating }, (_, i) => (
            <Star key={i} size={10} fill="currentColor" stroke="currentColor" />
          ))}
        </span>
      ) : (
        <span className="text-faint">—</span>
      )
    case 'label':
      return t.label ? (
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: LABEL_COLORS[t.label] }} />
          {tr(`viewer.labels.${t.label}`)}
        </span>
      ) : null
    case 'flag':
      return t.flag === 'pick' ? (
        <span className="flex items-center gap-1">
          <Flag size={11} /> {tr('viewer.list.pick')}
        </span>
      ) : t.flag === 'reject' ? (
        <span className="flex items-center gap-1 text-err">
          <X size={12} /> {tr('viewer.list.reject')}
        </span>
      ) : null
    case 'dims':
      return t.w && t.h ? `${t.w} × ${t.h}` : '—'
    case 'size':
      return d ? fmtBytes(d.size) : ''
    case 'type':
      return typeOf(t)
    case 'camera':
      return d ? cameraOf(d) : ''
    case 'lens':
      return d?.lens ?? ''
    case 'iso':
      return d?.iso ? String(d.iso) : ''
    case 'aperture':
      return d?.fNumber ? `ƒ/${d.fNumber}` : ''
    case 'shutter':
      return d?.exposure ? fmtExposure(d.exposure) : ''
    case 'focal':
      return d?.focal ? tr('viewer.list.focal', { focal: Math.round(d.focal) }) : ''
    case 'folder':
      return d?.folder ?? ''
  }
}
