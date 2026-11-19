import { Check, RotateCcw, Trash2, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { Button, cx } from '../../components/ui'
import { moveTo, showPicks, trashRejects, type CullCtx } from './control'
import { firstUnreviewed, type CullProgress } from './logic'
import { sessionOf, useCull } from './store'

/** Session summary: show picks, trash rejects (with RAW/JPEG partners), resume or start over. */
export function FinishScreen({ ctx, progress }: { ctx: CullCtx; progress: CullProgress }) {
  const remaining = progress.total - progress.reviewed
  const close = () => useCull.getState().setFinished(null)
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-ok/20 text-ok">
        <Check size={22} />
      </div>
      <div className="text-[17px] font-semibold">{remaining ? t('cull.finish.paused') : t('cull.finish.allReviewed')}</div>
      <div className="grid grid-cols-4 gap-6 text-[12px]">
        {[
          [t('cull.finish.reviewed'), t('cull.finish.reviewedValue', { reviewed: progress.reviewed, total: progress.total }), 'text-fg'],
          [t('cull.finish.picks'), String(progress.picks), 'text-ok'],
          [t('cull.finish.rejects'), String(progress.rejects), 'text-err'],
          [t('cull.finish.skipped'), String(progress.skipped), 'text-muted']
        ].map(([k, v, c]) => (
          <div key={k}>
            <div className={cx('text-[20px] font-semibold tabular', c)}>{v}</div>
            <div className="text-muted">{k}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="primary" disabled={!progress.picks} onClick={() => showPicks(ctx)}>
          <Check size={13} /> {t('cull.finish.showPicks')}
        </Button>
        <Button variant="danger" disabled={!progress.rejects} onClick={() => void trashRejects(ctx)}>
          <Trash2 size={13} /> {t('cull.finish.trashRejects')}
        </Button>
        {remaining > 0 && (
          <Button
            onClick={() => {
              close()
              const i = firstUnreviewed(ctx.list, sessionOf(ctx.key).marks, 0)
              if (i >= 0) moveTo(ctx, i)
            }}
          >
            {t('cull.finish.review', { count: remaining })}
          </Button>
        )}
        <Button variant="ghost" onClick={close}>
          <X size={13} /> {t('cull.finish.keepCulling')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            useCull.getState().dispatch(ctx.key, { type: 'reset' })
            close()
            moveTo(ctx, 0)
          }}
        >
          <RotateCcw size={13} /> {t('cull.finish.startOver')}
        </Button>
      </div>
      <div className="max-w-md text-[12px] text-faint">{t('cull.finish.note')}</div>
    </div>
  )
}
