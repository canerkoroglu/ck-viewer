import { useEffect, useState } from 'react'
import { Loader2, Pause, WifiOff } from 'lucide-react'
import { onEvent, rpc } from '../lib/rpc'
import { logged } from '../lib/report'
import { fmtCount, fmtEta } from '../lib/format'
import { selectionCount, useApp } from '../stores/app'
import { cx } from './ui'
import { SafetyIndicator } from './SafetyIndicator'
import { JobCenter } from './JobCenter'
import { TileStyleSegment } from '../features/viewer/BrowseControls'
import { StacksMenuButton } from '../features/cull/StacksMenu'

/** Status bar (UI_UX §2) with inline job progress, the job center popover (§4.11, SYS-08) and the "What's safe" indicator. */

export function StatusBar() {
  const s = useApp()
  const count = selectionCount(s)
  const [offline, setOffline] = useState(false)
  const [drag, setDrag] = useState<{ done: number; total: number } | null>(null)
  useEffect(() => {
    void rpc('settings.getAll', {})
      .then((x) => setOffline(x['privacy.offline']))
      .catch(logged('statusbar.settings'))
    const offs = [
      onEvent('jobs.progress', (j) => useApp.getState().set('jobs', j)),
      onEvent('toast', (t) => useApp.getState().toast(t.message, t.kind ?? 'info')),
      onEvent('settings.changed', (p) => p.key === 'privacy.offline' && setOffline(p.value === true)),
      onEvent('drag.progress', (p) => setDrag(p.done < p.total ? p : null))
    ]
    void rpc('jobs.list', {})
      .then((j) => useApp.getState().set('jobs', j))
      .catch(logged('statusbar.jobs'))
    return () => offs.forEach((o) => o())
  }, [])
  const active = s.jobs.filter((j) => j.total > j.done)
  const main = active[0]
  return (
    <footer className="relative flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-3 text-[11px] text-muted">
      <span className="tabular">
        {fmtCount(s.total)} items
        {s.photos > s.total && ` · ${fmtCount(s.photos - s.total)} more in stacks`}
        {count > 0 && ` · ${fmtCount(count)} selected`}
      </span>
      <div className="flex-1" />
      {drag && (
        <span className="flex items-center gap-1 text-fg tabular">
          <Loader2 size={11} className="animate-spin" /> Preparing resized copies {drag.done}/{drag.total}
        </span>
      )}
      {offline && (
        <span className="flex items-center gap-1 text-warn">
          <WifiOff size={11} /> Offline mode
        </span>
      )}
      {main && (
        <button className="flex items-center gap-1.5 hover:text-fg" onClick={() => s.set('jobCenter', !s.jobCenter)}>
          {main.state === 'paused' || main.state === 'waiting' ? <Pause size={11} /> : <Loader2 size={11} className="animate-spin" />}
          <span className="tabular">
            {main.label} {fmtCount(main.done)}/{fmtCount(main.total)}
            {main.rate > 0 && ` (${main.rate.toFixed(main.rate < 10 ? 1 : 0)}/s, ${fmtEta(main.etaSec)})`}
          </span>
          {active.length > 1 && <span className="rounded bg-elev px-1">+{active.length - 1}</span>}
        </button>
      )}
      {!main && (
        <button className="hover:text-fg" onClick={() => s.set('jobCenter', !s.jobCenter)}>
          Idle
        </button>
      )}
      <SafetyIndicator />
      {s.nav.view === 'browse' && <StacksMenuButton />}
      {s.nav.view === 'browse' && <TileStyleSegment />}
      <input
        type="range"
        min={96}
        max={420}
        step={4}
        value={s.thumbSize}
        onChange={(e) => s.set('thumbSize', Number(e.target.value))}
        aria-label="Thumbnail size"
        className="w-24 accent-[var(--ck-accent)]"
      />
      {s.jobCenter && <JobCenter />}
    </footer>
  )
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed bottom-10 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      {toasts.map(({ id, kind, message, action }) => (
        <div
          key={id}
          className={cx(
            'pointer-events-auto flex items-center gap-3 rounded-lg border bg-elev px-3 py-2 text-[13px] text-fg shadow-xl',
            kind === 'error' ? 'border-err/60 border-l-4 border-l-err' : 'border-line'
          )}
        >
          <span>{message}</span>
          {action && (
            <button
              className="font-semibold text-accent hover:underline"
              onClick={() => {
                action.run()
                dismiss(id)
              }}
            >
              {action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
