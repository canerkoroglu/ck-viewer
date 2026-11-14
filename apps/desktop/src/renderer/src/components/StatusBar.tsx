import { useEffect, useState } from 'react'
import { Loader2, Pause, Play, RotateCw, WifiOff } from 'lucide-react'
import type { FailedItemDTO } from '@shared/contract'
import { onEvent, rpc } from '../lib/rpc'
import { fmtCount, fmtEta } from '../lib/format'
import { selectionCount, useApp } from '../stores/app'
import { Button, IconButton, Progress, cx } from './ui'
import { TileStyleSegment } from '../features/viewer/BrowseControls'

/** Status bar (UI_UX §2) with inline job progress and the job center popover (§4.11, SYS-08). */

export function StatusBar() {
  const s = useApp()
  const count = selectionCount(s)
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    void rpc('settings.getAll', {}).then((x) => setOffline(x['privacy.offline']))
    const offs = [
      onEvent('jobs.progress', (j) => useApp.getState().set('jobs', j)),
      onEvent('toast', (t) => useApp.getState().toast(t.message, t.kind ?? 'info')),
      onEvent('settings.changed', (p) => p.key === 'privacy.offline' && setOffline(p.value === true))
    ]
    void rpc('jobs.list', {}).then((j) => useApp.getState().set('jobs', j))
    return () => offs.forEach((o) => o())
  }, [])
  const active = s.jobs.filter((j) => j.total > j.done)
  const main = active[0]
  return (
    <footer className="relative flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-3 text-[11px] text-muted">
      <span className="tabular">
        {fmtCount(s.total)} items{count > 0 && ` · ${fmtCount(count)} selected`}
      </span>
      <div className="flex-1" />
      {offline && (
        <span className="flex items-center gap-1 text-warn">
          <WifiOff size={11} /> Offline mode
        </span>
      )}
      {main && (
        <button className="flex items-center gap-1.5 hover:text-fg" onClick={() => s.set('jobCenter', !s.jobCenter)}>
          {main.state === 'paused' ? <Pause size={11} /> : <Loader2 size={11} className="animate-spin" />}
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

function JobCenter() {
  const jobs = useApp((s) => s.jobs)
  const [failed, setFailed] = useState<FailedItemDTO[]>([])
  useEffect(() => void rpc('jobs.failed', { limit: 50 }).then(setFailed), [jobs.length])
  const pausedAll = jobs.length > 0 && jobs.every((j) => j.state === 'paused')
  return (
    <div className="absolute bottom-7 right-2 z-40 w-[420px] rounded-lg border border-line bg-panel p-3 text-[12px] text-fg shadow-2xl">
      <div className="mb-2 flex items-center">
        <div className="flex-1 font-semibold">Background jobs</div>
        <Button size="sm" variant="ghost" onClick={() => void rpc(pausedAll ? 'jobs.resume' : 'jobs.pause', {})}>
          {pausedAll ? <Play size={12} /> : <Pause size={12} />} {pausedAll ? 'Resume all' : 'Pause all'}
        </Button>
      </div>
      {!jobs.length && <div className="py-3 text-muted">Nothing running. New photos are processed automatically.</div>}
      {jobs.map((j) => (
        <div key={j.kind} className="py-1.5">
          <div className="mb-1 flex items-center gap-2">
            <span className="flex-1">{j.label}</span>
            <span className="tabular text-muted">
              {fmtCount(j.done)}/{fmtCount(j.total)} {j.rate > 0 && `· ${j.rate.toFixed(1)}/s · ${fmtEta(j.etaSec)}`}
            </span>
            <IconButton label={j.state === 'paused' ? 'Resume' : 'Pause'} className="h-5 w-5" onClick={() => void rpc(j.state === 'paused' ? 'jobs.resume' : 'jobs.pause', { kind: j.kind })}>
              {j.state === 'paused' ? <Play size={11} /> : <Pause size={11} />}
            </IconButton>
          </div>
          <Progress value={j.total ? j.done / j.total : 0} />
          {j.failed > 0 && <div className="mt-0.5 text-[11px] text-err">{j.failed} failed</div>}
        </div>
      ))}
      {failed.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <div className="mb-1 flex items-center">
            <span className="flex-1 font-semibold">Failed items</span>
            <Button size="sm" variant="ghost" onClick={() => void rpc('jobs.retryFailed', {}).then(() => setFailed([]))}>
              <RotateCw size={11} /> Retry failed
            </Button>
          </div>
          <div className="max-h-40 overflow-auto">
            {failed.map((f) => (
              <div key={`${f.task}-${f.photoId}`} className="flex gap-2 py-0.5 text-[11px]">
                <span className="w-16 shrink-0 text-muted">{f.task}</span>
                <span className="w-32 shrink-0 truncate">{f.name}</span>
                <span className={cx('min-w-0 flex-1 truncate text-err')} title={f.error ?? ''}>
                  {f.error}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed bottom-10 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            'pointer-events-auto flex items-center gap-3 rounded-lg border px-3 py-2 text-[13px] shadow-xl',
            t.kind === 'error' ? 'border-err/50 bg-[#3a1d1f]' : 'border-line bg-elev'
          )}
        >
          <span>{t.message}</span>
          {t.action && (
            <button
              className="font-semibold text-accent hover:underline"
              onClick={() => {
                t.action!.run()
                dismiss(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
