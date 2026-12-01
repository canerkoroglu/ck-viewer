import { Sparkles } from 'lucide-react'
import type { BestReason } from '@shared/types'
import { t } from '@shared/i18n'
import { cx } from '../../components/ui'

/** Tooltip of the suggested best shot: "Suggested best shot: sharpest, eyes open". */
export function bestTitle(reasons: readonly BestReason[]): string {
  const list = (reasons.length ? reasons : (['overall'] as const)).map((r) => t(`stacks.best.reason.${r}`))
  return t('stacks.best.title', { reasons: list.join(t('stacks.best.separator')) })
}

/** "Best" pill on the suggested best shot of a burst (grid tiles of an open stack, cull stage, filmstrip). */
export function BestBadge({ reasons, compact = false, className }: { reasons: readonly BestReason[]; compact?: boolean; className?: string }) {
  const title = bestTitle(reasons)
  return (
    <span
      title={title}
      aria-label={t('stacks.best.aria')}
      role="img"
      className={cx(
        'pointer-events-auto flex items-center gap-0.5 rounded bg-ok/90 font-semibold text-white shadow',
        compact ? 'h-[14px] px-0.5 text-[9px]' : 'h-[18px] px-1 text-[10px]',
        className
      )}
    >
      <Sparkles size={compact ? 8 : 10} />
      {!compact && t('stacks.best.badge')}
    </span>
  )
}
