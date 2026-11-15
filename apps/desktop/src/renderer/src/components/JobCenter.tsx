import { useEffect, useState } from 'react'
import { Pause, Play, RotateCw } from 'lucide-react'
import type { FailedItemDTO } from '@shared/contract'
import { rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { fmtCount, fmtEta } from '../lib/format'
import { useApp } from '../stores/app'
import { Button, IconButton, Progress, cx } from './ui'

/** Job center popover (UI_UX §4.11, SYS-08): per-task progress, pause/resume, failed items with retry. */
export function JobCenter() {
  const jobs = useApp((s) => s.jobs)
  const [failed, setFailed] = useState<FailedItemDTO[]>([])
  useEffect(() => {
    void rpc('jobs.failed', { limit: 50 }).then(setFailed).catch(logged('jobs.failed'))
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a job starting / finishing may add failed items: refresh the list
  }, [jobs.length])
  const pausedAll = jobs.length > 0 && jobs.every((j) => j.state === 'paused')
  const call = (p: Promise<unknown>) => void p.catch((e: unknown) => toastError(e, 'jobs'))
  return (
    <div className="absolute bottom-7 right-2 z-40 w-[420px] rounded-lg border border-line bg-panel p-3 text-[12px] text-fg shadow-2xl">
      <div className="mb-2 flex items-center">
        <div className="flex-1 font-semibold">Background jobs</div>
        <Button size="sm" variant="ghost" onClick={() => call(rpc(pausedAll ? 'jobs.resume' : 'jobs.pause', {}))}>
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
            <IconButton
              label={j.state === 'paused' ? 'Resume' : 'Pause'}
              className="h-5 w-5"
              onClick={() => call(rpc(j.state === 'paused' ? 'jobs.resume' : 'jobs.pause', { kind: j.kind }))}
            >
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
            <Button size="sm" variant="ghost" onClick={() => call(rpc('jobs.retryFailed', {}).then(() => setFailed([])))}>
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
