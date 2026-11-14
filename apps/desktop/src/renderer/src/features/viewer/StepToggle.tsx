import { ListChecks, Rows3 } from 'lucide-react'
import { selectionCount, useApp } from '../../stores/app'
import { IconButton } from '../../components/ui'

/** Viewer / Quick Look button: with 2+ selected, step through the selection (default) or every photo (Mod+Shift+A). */
export function StepToggle({ className = 'text-white/70' }: { className?: string }) {
  const count = useApp(selectionCount)
  const stepAll = useApp((s) => s.stepAll)
  if (count < 2) return null
  return (
    <IconButton
      label={stepAll ? 'Stepping through all photos — step through selection only (⌘⇧A)' : 'Stepping through selection — step through all photos (⌘⇧A)'}
      active={!stepAll}
      onClick={() => useApp.getState().set('stepAll', !stepAll)}
      className={className}
    >
      {stepAll ? <Rows3 size={14} /> : <ListChecks size={14} />}
    </IconButton>
  )
}
