import { ArrowLeft } from 'lucide-react'
import { useApp } from '../../stores/app'
import { Button, Progress, Toggle } from '../../components/ui'
import type { CullProgress } from './logic'
import { useCull } from './store'

/** Culling toolbar: back, session label, progress, review preferences, finish. */
export function CullHeader({ label, sessionKey, progress }: { label: string; sessionKey: string; progress: CullProgress | null }) {
  const autoAdvance = useCull((s) => s.autoAdvance)
  const onlyUnreviewed = useCull((s) => s.onlyUnreviewed)
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-panel px-3 text-[12px]">
      <Button size="sm" variant="ghost" onClick={() => useApp.getState().goBack()} title="Back to the grid (Esc)">
        <ArrowLeft size={12} /> Done
      </Button>
      <div className="min-w-0 max-w-[260px] truncate font-medium" title={label}>
        {label}
      </div>
      {progress && (
        <div className="flex min-w-[220px] flex-1 items-center gap-2">
          <div className="w-40">
            <Progress value={progress.total ? progress.reviewed / progress.total : 0} />
          </div>
          <span className="tabular text-muted">
            {progress.reviewed.toLocaleString()} of {progress.total.toLocaleString()} reviewed
          </span>
          <span className="tabular text-ok">{progress.picks} picks</span>
          <span className="tabular text-err">{progress.rejects} rejects</span>
        </div>
      )}
      <label className="flex items-center gap-1.5 text-muted">
        <Toggle checked={onlyUnreviewed} onChange={(v) => useCull.getState().setPref('onlyUnreviewed', v)} label="Only unreviewed" /> Only unreviewed
      </label>
      <label className="flex items-center gap-1.5 text-muted">
        <Toggle checked={autoAdvance} onChange={(v) => useCull.getState().setPref('autoAdvance', v)} label="Auto-advance" /> Auto-advance
      </label>
      <Button size="sm" variant="ghost" onClick={() => useCull.getState().setFinished(sessionKey)} disabled={!progress?.reviewed}>
        Finish…
      </Button>
    </header>
  )
}
