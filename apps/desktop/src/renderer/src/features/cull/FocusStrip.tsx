import type { TileDTO } from '@shared/types'
import { t, type MessageKey } from '@shared/i18n'
import { regionUrl } from '../../lib/thumb'
import { cx } from '../../components/ui'
import { focusOne, useAsync } from './data'
import { focusTone, sharpnessLevel, type SharpnessLevel } from './focus'

const TONE_BG = { ok: 'bg-ok', warn: 'bg-warn', err: 'bg-err' } as const

const LEVEL: Record<SharpnessLevel, { cls: string; note: MessageKey }> = {
  none: { cls: 'text-faint', note: 'cull.focus.level.none' },
  blurry: { cls: 'text-err', note: 'cull.focus.level.blurry' },
  soft: { cls: 'text-warn', note: 'cull.focus.level.whole' },
  sharp: { cls: 'text-ok', note: 'cull.focus.level.whole' }
}

function Bar({ value }: { value: number | null }) {
  const v = value ?? 0
  return (
    <div className="flex items-center gap-1.5" title={t('cull.focus.barHint')}>
      <div className="h-1.5 w-14 overflow-hidden rounded bg-line">
        <div className={cx('h-full', value === null ? 'bg-faint' : TONE_BG[focusTone(v)])} style={{ width: `${Math.round(v * 100)}%` }} />
      </div>
      <span className="w-8 text-[10px] text-muted tabular">{value === null ? '—' : t('cull.focus.percent', { value: Math.round(v * 100) / 100 })}</span>
    </div>
  )
}

/** Face/eye focus crops and sharpness of the current photo (people.focus). */
export function FocusStrip({ id, t: tile, rev }: { id: number; t: TileDTO | undefined; rev: number }) {
  const data = useAsync(id, focusOne, tile?.tv ?? rev)
  const blur = data?.blur ?? null
  const level = LEVEL[sharpnessLevel(blur)]
  return (
    <div className="flex h-[118px] shrink-0 items-center gap-4 overflow-x-auto border-t border-line bg-panel px-3">
      <div className="w-36 shrink-0 text-[12px]">
        <div className="text-muted">{t('cull.focus.sharpness')}</div>
        <div className={cx('text-[18px] font-semibold tabular', level.cls)}>{blur === null ? '—' : Math.round(blur)}</div>
        <div className="text-[11px] text-faint">{t(level.note)}</div>
        {data?.focus !== null && data?.focus !== undefined && (
          <div className="mt-1 flex items-center gap-1 text-[11px] text-muted">
            {t('cull.focus.faces')} <Bar value={data.focus} />
          </div>
        )}
      </div>
      {!data ? (
        <span className="text-[12px] text-faint">{t('cull.focus.checking')}</span>
      ) : !data.faces.length ? (
        <span className="text-[12px] text-faint">{t('cull.focus.noFaces')}</span>
      ) : (
        data.faces.map((f) => (
          <div key={f.id} className="flex shrink-0 flex-col gap-1">
            <div className="flex gap-1">
              <img src={regionUrl(id, f.box, 180)} alt="" className="h-[78px] w-[78px] rounded object-cover" draggable={false} />
              {f.eyes.length === 2 && (
                <div className="flex flex-col gap-1">
                  {f.eyes.map((e, i) => (
                    <img key={i} src={regionUrl(id, e, 120)} alt="" className="h-[37px] w-[37px] rounded object-cover" draggable={false} />
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="max-w-[70px] truncate text-[11px] text-muted">{f.personName ?? ''}</span>
              <Bar value={f.focus} />
            </div>
          </div>
        ))
      )}
    </div>
  )
}
