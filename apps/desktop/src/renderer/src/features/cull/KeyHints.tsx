import type { ReactNode } from 'react'
import { t, type MessageKey } from '@shared/i18n'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { Kbd } from '../../components/ui'

const HINTS: [ReactNode, MessageKey][] = [
  [<ArrowUp key="k" size={10} />, 'cull.keys.pick'],
  [<ArrowDown key="k" size={10} />, 'cull.keys.reject'],
  [<ArrowRight key="k" size={10} />, 'cull.keys.skip'],
  [<ArrowLeft key="k" size={10} />, 'cull.keys.back'],
  ['0–5', 'cull.keys.rate'],
  ['Z', 'cull.keys.zoom'],
  ['U', 'cull.keys.unflag'],
  ['⌘Z', 'cull.keys.undo']
]

/** Footer of the culling view: the keys. */
export function KeyHints() {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-[11px] text-muted">
      {HINTS.map(([key, label]) => (
        <span key={label} className="flex items-center gap-1">
          <Kbd>{key}</Kbd> {t(label)}
        </span>
      ))}
    </footer>
  )
}
