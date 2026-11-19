import { useEffect, useEffectEvent, useState } from 'react'
import { Pause, Play, RotateCw, X } from 'lucide-react'
import type { FailedItemDTO } from '@shared/contract'
import type { JobDTO } from '@shared/types'
import { t } from '@shared/i18n'
import { rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { fmtCount, fmtEta } from '../lib/format'
import { useApp } from '../stores/app'
import { Button, IconButton, Progress, cx } from './ui'

/** Status line for a job that is not simply running. */
export function jobStateText(j: JobDTO): string | null {
  if (j.state === 'paused') return t('shell.jobs.paused')
  if (j.state === 'cancelling') return t('shell.jobs.cancelling')
  if (j.state === 'waiting') return j.hold === 'battery' ? t('shell.jobs.waitingPower') : t('shell.jobs.waitingIdle')
  return null
}

/** "Pause all" acts on jobs that can pause; it reads "Resume all" once every one of them is paused. */
export const allPaused = (jobs: JobDTO[]): boolean => {
  const p = jobs.filter((j) => j.pausable)
  return p.length > 0 && p.every((j) => j.state === 'paused')
}

const call = (p: Promise<unknown>) => void p.catch((e: unknown) => toastError(e, 'jobs'))

/** Pause/resume and cancel buttons of one job (job center and Settings › Maintenance). */
export function JobControls({ job: j, size = 11 }: { job: JobDTO; size?: number }) {
  const paused = j.state === 'paused'
  return (
    <>
      {j.pausable && (
        <IconButton
          label={paused ? t('shell.jobs.resume', { job: j.label }) : t('shell.jobs.pause', { job: j.label })}
          className="h-5 w-5"
          disabled={j.state === 'cancelling'}
          onClick={() => call(rpc(paused ? 'jobs.resume' : 'jobs.pause', { kind: j.kind }))}
        >
          {paused ? <Play size={size} /> : <Pause size={size} />}
        </IconButton>
      )}
      {j.cancellable && (
        <IconButton
          label={t('shell.jobs.cancel', { job: j.label })}
          className="h-5 w-5"
          disabled={j.state === 'cancelling'}
          onClick={() => call(rpc('jobs.cancel', { kind: j.kind }))}
        >
          <X size={size} />
        </IconButton>
      )}
    </>
  )
}

/** Job center popover (UI_UX §4.11, SYS-08): per-job progress, pause/resume, cancel, failed items with retry. */
export function JobCenter() {
  const jobs = useApp((s) => s.jobs)
  const [failed, setFailed] = useState<FailedItemDTO[]>([])
  const reload = () => void rpc('jobs.failed', { limit: 50 }).then(setFailed).catch(logged('jobs.failed'))
  const refresh = useEffectEvent(reload)
  // Jobs come from the `jobs.progress` event: refresh when a job starts / finishes or any job's failure count moves.
  const failKey = `${jobs.length}:${jobs.reduce((n, j) => n + j.failed, 0)}`
  useEffect(() => {
    refresh()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the key changes exactly when failed items may have changed
  }, [failKey])
  const pausedAll = allPaused(jobs)
  return (
    <div className="absolute bottom-7 right-2 z-40 w-[420px] rounded-lg border border-line bg-panel p-3 text-[12px] text-fg shadow-2xl">
      <div className="mb-2 flex items-center">
        <div className="flex-1 font-semibold">{t('shell.jobs.title')}</div>
        <Button size="sm" variant="ghost" onClick={() => call(rpc(pausedAll ? 'jobs.resume' : 'jobs.pause', {}))}>
          {pausedAll ? <Play size={12} /> : <Pause size={12} />} {pausedAll ? t('shell.jobs.resumeAll') : t('shell.jobs.pauseAll')}
        </Button>
      </div>
      {!jobs.length && <div className="py-3 text-muted">{t('shell.jobs.nothing')}</div>}
      {jobs.map((j) => {
        const note = jobStateText(j)
        return (
          <div key={j.kind} className="py-1.5">
            <div className="mb-1 flex items-center gap-2">
              <span className="flex-1">{j.label}</span>
              <span className="tabular text-muted">
                {fmtCount(j.done)}/{fmtCount(j.total)} {j.rate > 0 && t('shell.jobs.rate', { rate: j.rate, eta: fmtEta(j.etaSec) })}
              </span>
              <JobControls job={j} />
            </div>
            <Progress value={j.total ? j.done / j.total : 0} />
            {(note || j.failed > 0) && (
              <div className="mt-0.5 flex gap-2 text-[11px]">
                {note && <span className="text-muted">{note}</span>}
                {j.failed > 0 && <span className="text-err">{t('shell.jobs.failed', { count: String(j.failed) })}</span>}
              </div>
            )}
          </div>
        )
      })}
      {failed.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <div className="mb-1 flex items-center">
            <span className="flex-1 font-semibold">{t('shell.jobs.failedItems')}</span>
            <Button size="sm" variant="ghost" onClick={() => call(rpc('jobs.retryFailed', {}).then(() => setFailed([])))}>
              <RotateCw size={11} /> {t('shell.jobs.retryAll')}
            </Button>
          </div>
          <div className="max-h-40 overflow-auto">
            {failed.map((f) => (
              <div key={`${f.task}-${f.photoId}`} className="flex items-center gap-2 py-0.5 text-[11px]">
                <span className="w-16 shrink-0 text-muted">{f.task}</span>
                <span className="w-32 shrink-0 truncate">{f.name}</span>
                <span className={cx('min-w-0 flex-1 truncate text-err')} title={f.error ?? ''}>
                  {f.error}
                </span>
                <IconButton
                  label={t('shell.jobs.retry', { name: f.name || t('shell.jobs.thisItem') })}
                  className="h-5 w-5"
                  onClick={() => call(rpc('jobs.retryFailed', { task: f.task, photoId: f.photoId }).then(reload))}
                >
                  <RotateCw size={11} />
                </IconButton>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
