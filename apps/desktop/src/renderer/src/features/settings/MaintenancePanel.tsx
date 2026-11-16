import { useCallback, useEffect, useState } from 'react'
import { Pause, Play, RotateCw } from 'lucide-react'
import type { FailedItemDTO } from '@shared/contract'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtCount, fmtEta } from '../../lib/format'
import { logged, reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, IconButton, Progress } from '../../components/ui'
import { JobControls, allPaused, jobStateText } from '../../components/JobCenter'
import { Badge, Field, Group } from './parts'
import { CachesSettings } from './CachesSettings'

/** Settings › Maintenance: background jobs, failed items, caches, purge of missing files. */

const pauseResume = (paused: boolean) => void rpc(paused ? 'jobs.resume' : 'jobs.pause', {}).catch((e: unknown) => toastError(e, 'jobs.pause'))

export function MaintenancePanel() {
  const jobs = useApp((s) => s.jobs)
  const [failed, setFailed] = useState<FailedItemDTO[]>([])
  const [missing, setMissing] = useState<number | null>(null)
  const loadFailed = useCallback(
    () =>
      void rpc('jobs.failed', { limit: 200 })
        .then(setFailed)
        .catch((e: unknown) => {
          reportError('jobs.failed', e)
          setFailed([])
        }),
    []
  )
  const loadCounts = useCallback(
    () =>
      void rpc('library.counts', {})
        .then((c) => setMissing(c.missing ?? 0))
        .catch(logged('library.counts')),
    []
  )
  useEffect(() => {
    loadCounts()
    void rpc('jobs.list', {})
      .then((j) => useApp.getState().set('jobs', j))
      .catch(logged('jobs.list'))
    return onEvent('library.changed', loadCounts)
  }, [loadCounts])
  // Reload the failure list when the failed counters move, not on every progress tick.
  const failedTotal = jobs.reduce((a, j) => a + j.failed, 0)
  useEffect(loadFailed, [failedTotal, loadFailed])

  const retry = async (item?: FailedItemDTO) => {
    try {
      const n = await rpc('jobs.retryFailed', item ? { task: item.task, photoId: item.photoId } : {})
      useApp.getState().toast(n ? `Retrying ${fmtCount(n)} ${n === 1 ? 'item' : 'items'}` : 'Nothing to retry', 'success')
      loadFailed()
    } catch (e) {
      toastError(e, 'jobs.retryFailed')
    }
  }
  const purge = async () => {
    if (!missing) return
    const c = await native('dialog.confirm', {
      message: `Remove ${fmtCount(missing)} missing photos from the catalog?`,
      detail:
        'These files no longer exist at their recorded location. Their ratings, tags, faces and album memberships are removed. Photos on disconnected drives are not affected.',
      buttons: ['Remove from Catalog', 'Cancel'],
      destructive: true
    })
    if (c !== 0) return
    try {
      const r = await rpc('library.purgeMissing', {})
      useApp.getState().toast(`Removed ${fmtCount(r.removed)} missing photos`, 'success')
      loadCounts()
    } catch (e) {
      toastError(e, 'library.purgeMissing')
    }
  }

  const pausedAll = allPaused(jobs)
  return (
    <>
      <Group
        title="Background jobs"
        right={
          jobs.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => pauseResume(pausedAll)}>
              {pausedAll ? <Play size={12} /> : <Pause size={12} />} {pausedAll ? 'Resume all' : 'Pause all'}
            </Button>
          )
        }
      >
        {!jobs.length && <Field label="All caught up" description="New and changed photos are processed automatically." />}
        {jobs.map((j) => (
          <div key={j.kind} className="px-4 py-2.5">
            <div className="mb-1 flex items-center gap-2 text-[12px]">
              <span className="flex-1">{j.label}</span>
              <Badge tone={j.state === 'running' ? 'accent' : j.state === 'waiting' ? 'warn' : 'muted'}>{j.state}</Badge>
              <span className="w-40 text-right text-muted tabular">
                {fmtCount(j.done)} / {fmtCount(j.total)}
                {j.rate > 0 && ` · ${fmtEta(j.etaSec)}`}
              </span>
              <JobControls job={j} />
            </div>
            <Progress value={j.total ? j.done / j.total : 0} />
            {j.state !== 'running' && <div className="mt-0.5 text-[11px] text-muted">{jobStateText(j)}</div>}
            {j.failed > 0 && <div className="mt-0.5 text-[11px] text-err">{fmtCount(j.failed)} failed</div>}
          </div>
        ))}
      </Group>
      <Group
        title="Failed items"
        right={
          <Button size="sm" variant="ghost" onClick={() => void retry()} disabled={!failed.length}>
            <RotateCw size={12} /> Retry all
          </Button>
        }
      >
        {!failed.length && <Field label="No failures" />}
        {failed.length > 0 && (
          <div className="max-h-64 overflow-auto py-1 text-[12px]">
            {failed.map((f) => (
              <div key={`${f.task}-${f.photoId}`} className="flex items-center gap-3 px-4 py-0.5">
                <span className="w-20 shrink-0 text-muted">{f.task}</span>
                <span className="w-48 shrink-0 truncate" title={f.name}>
                  {f.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-err" title={f.error ?? ''}>
                  {f.error}
                </span>
                <span className="shrink-0 text-faint tabular">×{f.attempts}</span>
                <IconButton label={`Retry ${f.name || 'this item'}`} className="h-5 w-5" onClick={() => void retry(f)}>
                  <RotateCw size={11} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </Group>
      <CachesSettings />
      <Group title="Catalog">
        <Field
          label="Purge missing files"
          description={missing === null ? 'Counting…' : missing ? `${fmtCount(missing)} photos point to files that no longer exist.` : 'No missing files.'}
        >
          <Button size="sm" variant="danger" onClick={() => void purge()} disabled={!missing}>
            Purge…
          </Button>
        </Field>
      </Group>
    </>
  )
}
