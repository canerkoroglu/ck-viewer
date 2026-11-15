import { Check, RotateCcw, Trash2, X } from 'lucide-react'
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
      <div className="text-[17px] font-semibold">{remaining ? 'Culling paused' : 'All photos reviewed'}</div>
      <div className="grid grid-cols-4 gap-6 text-[12px]">
        {[
          ['Reviewed', `${progress.reviewed} of ${progress.total}`, 'text-fg'],
          ['Picks', String(progress.picks), 'text-ok'],
          ['Rejects', String(progress.rejects), 'text-err'],
          ['Skipped', String(progress.skipped), 'text-muted']
        ].map(([k, v, c]) => (
          <div key={k}>
            <div className={cx('text-[20px] font-semibold tabular', c)}>{v}</div>
            <div className="text-muted">{k}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="primary" disabled={!progress.picks} onClick={() => showPicks(ctx)}>
          <Check size={13} /> Show picks
        </Button>
        <Button variant="danger" disabled={!progress.rejects} onClick={() => void trashRejects(ctx)}>
          <Trash2 size={13} /> Trash rejects…
        </Button>
        {remaining > 0 && (
          <Button
            onClick={() => {
              close()
              const i = firstUnreviewed(ctx.list, sessionOf(ctx.key).marks, 0)
              if (i >= 0) moveTo(ctx, i)
            }}
          >
            Review {remaining} unreviewed
          </Button>
        )}
        <Button variant="ghost" onClick={close}>
          <X size={13} /> Keep culling
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            useCull.getState().dispatch(ctx.key, { type: 'reset' })
            close()
            moveTo(ctx, 0)
          }}
        >
          <RotateCcw size={13} /> Start over
        </Button>
      </div>
      <div className="max-w-md text-[12px] text-faint">
        Flags are saved as you go. "Trash rejects" also moves the RAW (or JPEG) partner of a rejected RAW+JPEG pair; you confirm before anything moves.
      </div>
    </div>
  )
}
