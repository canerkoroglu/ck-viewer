import type { PhotoDetailDTO } from '@shared/types'
import { t } from '@shared/i18n'
import { fmtBytes, fmtExposure, fmtTaken } from '../../lib/format'
import { LABEL_COLORS, cx } from '../ui'
import type { InfoMode } from '../../features/viewer/logic'

/** Info overlay (Tab cycles none → basic → EXIF): date, place, size, label/flag; EXIF adds camera, exposure, file. */
export function InfoOverlay({ detail, mode, raised }: { detail: PhotoDetailDTO; mode: Exclude<InfoMode, 'none'>; raised: boolean }) {
  const ex = detail.exif
  const place = detail.location && [detail.location.city, detail.location.admin1, detail.location.country].filter(Boolean).join(', ')
  const exposure =
    ex &&
    [
      ex.fNumber && `ƒ/${ex.fNumber}`,
      ex.exposure && fmtExposure(ex.exposure),
      ex.iso && t('viewer.info.iso', { iso: ex.iso }),
      ex.focal && t('viewer.info.focal', { focal: ex.focal })
    ]
      .filter(Boolean)
      .join('  ')
  return (
    <div
      className={cx(
        'pointer-events-none absolute right-3 max-w-sm rounded-lg bg-black/60 px-3 py-2 text-xs leading-5 backdrop-blur',
        raised ? 'bottom-16' : 'bottom-3'
      )}
      aria-live="polite"
    >
      {detail.title && <div className="font-medium">{detail.title}</div>}
      <div className="font-medium">{fmtTaken(detail.taken)}</div>
      {place && <div className="text-white/70">{place}</div>}
      {detail.w && (
        <div className="text-white/50 tabular">
          {detail.w} × {detail.h}
          {detail.label && (
            <span className="ml-2 inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: LABEL_COLORS[detail.label] }} />
              {detail.label}
            </span>
          )}
          {detail.flag && <span className="ml-2 uppercase">{detail.flag}</span>}
        </div>
      )}
      {mode === 'exif' && (
        <div className="mt-1 border-t border-white/15 pt-1 text-white/70 tabular">
          {ex && (
            <>
              <div>{[ex.make && !ex.model?.startsWith(ex.make) ? ex.make : null, ex.model].filter(Boolean).join(' ') || '—'}</div>
              {ex.lens && <div>{ex.lens}</div>}
              {exposure && <div>{exposure}</div>}
              {(ex.focal35 || ex.bias !== null || ex.flash !== null) && (
                <div>
                  {[
                    ex.focal35 && t('viewer.info.focal35', { focal: ex.focal35 }),
                    ex.bias !== null && ex.bias !== 0 && t('viewer.info.bias', { bias: `${ex.bias > 0 ? '+' : ''}${ex.bias}` }),
                    ex.flash !== null && t(ex.flash & 1 ? 'viewer.info.flashFired' : 'viewer.info.noFlash')
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
              {(ex.software || ex.colorSpace) && <div>{[ex.colorSpace, ex.software].filter(Boolean).join(' · ')}</div>}
              {ex.creator && <div>© {ex.copyright || ex.creator}</div>}
            </>
          )}
          {detail.file && (
            <div className="text-white/50">
              {detail.fmt.toUpperCase()} · {fmtBytes(detail.file.size)}
              <div className="truncate" title={detail.file.path}>
                {detail.file.path}
              </div>
            </div>
          )}
          {detail.caption && <div className="mt-1 whitespace-pre-wrap text-white/80">{detail.caption}</div>}
        </div>
      )}
    </div>
  )
}
