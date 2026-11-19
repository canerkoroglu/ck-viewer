import { ChevronLeft, ChevronRight, Layers, Images } from 'lucide-react'
import type { TileDTO } from '@shared/types'
import { t as tr } from '@shared/i18n'
import { cx } from '../../components/ui'
import { stackLabel, toggleStack } from './stacks'

/** Stack badge on a head tile: kind icon + member count; click expands/collapses the stack inline (G). */
export function StackBadge({ t }: { t: TileDTO }) {
  if (!t.stackHead || !t.stackCount || !t.stackKind) return null
  const label = stackLabel(t.stackKind)
  const Icon = t.stackKind === 'raw_jpeg' ? Images : Layers
  return (
    <button
      type="button"
      title={tr('stacks.badge.title', { label, count: t.stackCount, open: t.stackOpen === true })}
      aria-label={tr('stacks.badge.aria', { label, count: t.stackCount, open: t.stackOpen === true })}
      aria-expanded={t.stackOpen === true}
      onClick={(e) => {
        e.stopPropagation()
        void toggleStack(t)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      draggable={false}
      className={cx(
        'absolute left-1 top-1 z-10 flex h-[18px] items-center gap-0.5 rounded px-1 text-[10px] font-semibold text-white shadow',
        t.stackOpen ? 'bg-accent' : 'bg-black/65 hover:bg-black/80'
      )}
    >
      <Icon size={10} />
      {t.stackKind === 'raw_jpeg' ? tr('stacks.badge.rawJpeg') : t.stackCount}
      {t.stackOpen ? <ChevronLeft size={10} /> : <ChevronRight size={10} />}
    </button>
  )
}
