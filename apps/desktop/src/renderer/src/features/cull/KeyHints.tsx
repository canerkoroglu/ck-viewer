import type { ReactNode } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { Kbd } from '../../components/ui'

const HINTS: [ReactNode, string][] = [
  [<ArrowUp key="k" size={10} />, 'Pick'],
  [<ArrowDown key="k" size={10} />, 'Reject'],
  [<ArrowRight key="k" size={10} />, 'Skip'],
  [<ArrowLeft key="k" size={10} />, 'Back'],
  ['0–5', 'Rate'],
  ['Z', '100 %'],
  ['U', 'Unflag'],
  ['⌘Z', 'Undo']
]

/** Footer of the culling view: the keys. */
export function KeyHints() {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-[11px] text-muted">
      {HINTS.map(([key, label]) => (
        <span key={label} className="flex items-center gap-1">
          <Kbd>{key}</Kbd> {label}
        </span>
      ))}
    </footer>
  )
}
