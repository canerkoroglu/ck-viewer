import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DatabaseBackup, FileCheck2, Globe, KeyRound, Loader2, Pause, Play, RotateCw, Shield, ShieldAlert, ShieldCheck, WifiOff } from 'lucide-react'
import type { FailedItemDTO, Settings } from '@shared/contract'
import type { BackupDTO } from '@shared/contract/fileops'
import type { PeopleSummaryDTO } from '@shared/contract/people'
import type { XmpStatusDTO } from '@shared/contract/tags'
import { errMessage, native, onEvent, rpc } from '../lib/rpc'
import { fmtCount, fmtEta } from '../lib/format'
import { selectionCount, useApp } from '../stores/app'
import { Button, IconButton, Progress, cx } from './ui'
import { TileStyleSegment } from '../features/viewer/BrowseControls'
import { StacksMenuButton } from '../features/cull/StacksMenu'

/** Status bar (UI_UX §2) with inline job progress, the job center popover (§4.11, SYS-08) and the "What's safe" indicator. */

export function StatusBar() {
  const s = useApp()
  const count = selectionCount(s)
  const [offline, setOffline] = useState(false)
  const [drag, setDrag] = useState<{ done: number; total: number } | null>(null)
  useEffect(() => {
    void rpc('settings.getAll', {}).then((x) => setOffline(x['privacy.offline']))
    const offs = [
      onEvent('jobs.progress', (j) => useApp.getState().set('jobs', j)),
      onEvent('toast', (t) => useApp.getState().toast(t.message, t.kind ?? 'info')),
      onEvent('settings.changed', (p) => p.key === 'privacy.offline' && setOffline(p.value === true)),
      onEvent('drag.progress', (p) => setDrag(p.done < p.total ? p : null))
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

// ---------------------------------------------------------------------------------------------
// "What's safe": sidecars, backups, offline switch, face-data encryption, network use today.

interface SafetyData {
  xmp: XmpStatusDTO | null
  lastBackup: number | null
  settings: Settings | null
  faces: PeopleSummaryDTO | null
  requestsToday: number | null
}

type Tone = 'ok' | 'warn' | 'info'
interface SafetyRow {
  key: string
  icon: ReactNode
  tone: Tone
  title: string
  detail: string
  action?: { label: string; run: () => Promise<unknown> | void }
}

const DAY = 86400000

function fmtAgo(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000)
  if (min < 2) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

function safetyRows(d: SafetyData): SafetyRow[] {
  const rows: SafetyRow[] = []
  const policy = d.settings?.['metadata.writePolicy']
  if (d.xmp && policy === 'sidecar') {
    const { pending, failed } = d.xmp
    rows.push({
      key: 'xmp',
      icon: <FileCheck2 size={13} />,
      tone: failed ? 'warn' : 'ok',
      title: failed ? `XMP sidecars: ${fmtCount(failed)} failed` : pending ? `XMP sidecars: ${fmtCount(pending)} pending` : 'XMP sidecars in sync',
      detail: failed
        ? 'Some edits could not be written next to the photos (read-only folder or offline drive). They are safe in the catalog.'
        : 'Ratings, labels and keywords are written to .xmp files next to your photos. Originals are never modified.',
      action: failed || pending ? { label: 'Sync now', run: () => rpc('xmp.syncNow', {}) } : undefined
    })
  } else if (d.settings) {
    rows.push({
      key: 'xmp',
      icon: <FileCheck2 size={13} />,
      tone: 'info',
      title: 'Edits stay in the catalog',
      detail: 'Sidecar writing is off (Settings › Metadata). Originals are never modified.'
    })
  }
  const schedule = d.settings?.['backup.schedule'] ?? 'daily'
  const maxAge = schedule === 'weekly' ? 8 * DAY : 2 * DAY
  const stale = d.lastBackup === null || Date.now() - d.lastBackup > maxAge
  rows.push({
    key: 'backup',
    icon: <DatabaseBackup size={13} />,
    tone: stale ? 'warn' : 'ok',
    title: d.lastBackup ? `Catalog backed up ${fmtAgo(d.lastBackup)}` : 'No catalog backup yet',
    detail: schedule === 'off' ? 'Automatic backups are off (Settings › Maintenance).' : `Automatic ${schedule} backups of ratings, tags, albums and faces.`,
    action: stale ? { label: 'Back up now', run: () => rpc('fileops.backupNow', {}) } : undefined
  })
  const offline = d.settings?.['privacy.offline'] ?? false
  rows.push({
    key: 'offline',
    icon: offline ? <WifiOff size={13} /> : <Globe size={13} />,
    tone: offline ? 'ok' : 'info',
    title: offline ? 'Offline mode is on' : 'Offline mode is off',
    detail: offline
      ? 'CK Viewer makes no network requests at all.'
      : 'Only map tiles, model downloads and services you enable go online; photos are never uploaded.'
  })
  if (d.faces?.enabled) {
    const e = d.faces.encryption
    const plain = e.plain > 0
    rows.push({
      key: 'faces',
      icon: <KeyRound size={13} />,
      tone: e.enabled && e.keyAvailable && !plain ? 'ok' : 'warn',
      title: !e.enabled
        ? 'Face data is not encrypted'
        : !e.keyAvailable
          ? 'Face data key unavailable'
          : plain
            ? `Encrypting face data (${fmtCount(e.plain)} left)`
            : 'Face data encrypted',
      detail: e.enabled
        ? 'Face embeddings are encrypted with a key kept in your Keychain.'
        : 'Turn on encryption in Settings › Faces to protect face embeddings at rest.'
    })
  }
  if (d.requestsToday !== null) {
    rows.push({
      key: 'net',
      icon: <Globe size={13} />,
      tone: 'info',
      title: d.requestsToday ? `${fmtCount(d.requestsToday)} network ${d.requestsToday === 1 ? 'request' : 'requests'} today` : 'No network requests today',
      detail: 'Every request goes through the app’s network gateway and is logged (Settings › Privacy).'
    })
  }
  return rows
}

function startOfToday(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function countToday(log: unknown[]): number {
  const since = startOfToday()
  let n = 0
  for (const r of log) {
    if (!r || typeof r !== 'object' || !('t' in r) || typeof r.t !== 'string') continue
    const t = Date.parse(r.t)
    if (t < since) break // newest first
    n++
  }
  return n
}

function useSafety(): [SafetyData, () => void] {
  const [d, setD] = useState<SafetyData>({ xmp: null, lastBackup: null, settings: null, faces: null, requestsToday: null })
  const load = useCallback(() => {
    const ok = <T,>(p: Promise<T>) => p.catch(() => null)
    void Promise.all([
      ok(rpc('xmp.status', {})),
      ok(rpc('fileops.backups', {})),
      ok(rpc('settings.getAll', {})),
      ok(rpc('people.summary', {})),
      ok(native('app.egressLog', { limit: 5000 }))
    ]).then(([xmp, backups, settings, faces, log]) =>
      setD({
        xmp,
        lastBackup: backups?.length ? Math.max(...backups.map((b: BackupDTO) => b.createdAt)) : null,
        settings,
        faces,
        requestsToday: log ? countToday(log) : null
      })
    )
  }, [])
  useEffect(() => {
    load()
    let timer = 0
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(load, 1500)
    }
    const offs = [onEvent('settings.changed', soon), onEvent('fileops.changed', soon), onEvent('people.changed', soon), onEvent('photo.changed', soon)]
    const tick = window.setInterval(load, 60000)
    return () => {
      offs.forEach((o) => o())
      window.clearTimeout(timer)
      window.clearInterval(tick)
    }
  }, [load])
  return [d, load]
}

function SafetyIndicator() {
  const [data, reload] = useSafety()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const rows = safetyRows(data)
  const warn = rows.some((r) => r.tone === 'warn')
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])
  const loading = !data.settings
  const Icon = loading ? Shield : warn ? ShieldAlert : ShieldCheck
  return (
    <div ref={ref} className="relative flex items-center" data-tour="safety">
      <button
        aria-label={warn ? 'What’s safe: needs attention' : 'What’s safe: all good'}
        title="What’s safe"
        aria-expanded={open}
        onClick={() => {
          if (!open) reload()
          setOpen(!open)
        }}
        className={cx('flex items-center gap-1 hover:text-fg', !loading && (warn ? 'text-warn' : 'text-ok'))}
      >
        <Icon size={12} />
        <span>{loading ? 'Safety' : warn ? 'Check' : 'Safe'}</span>
      </button>
      {open && (
        <div
          className="absolute bottom-6 right-0 z-40 w-[380px] rounded-lg border border-line bg-panel p-3 text-[12px] text-fg shadow-2xl"
          role="dialog"
          aria-label="What’s safe"
        >
          <div className="mb-2 font-semibold">What’s safe</div>
          <div className="space-y-2.5">
            {rows.map((r) => (
              <div key={r.key} className="flex gap-2">
                <span className={cx('mt-px shrink-0', r.tone === 'ok' ? 'text-ok' : r.tone === 'warn' ? 'text-warn' : 'text-muted')}>{r.icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{r.title}</div>
                  <div className="leading-snug text-muted">{r.detail}</div>
                </div>
                {r.action && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void Promise.resolve(r.action!.run())
                        .then(() => reload())
                        .catch((e: unknown) => useApp.getState().toast(errMessage(e), 'error'))
                    }
                  >
                    {r.action.label}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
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
            <IconButton
              label={j.state === 'paused' ? 'Resume' : 'Pause'}
              className="h-5 w-5"
              onClick={() => void rpc(j.state === 'paused' ? 'jobs.resume' : 'jobs.pause', { kind: j.kind })}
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
            'pointer-events-auto flex items-center gap-3 rounded-lg border bg-elev px-3 py-2 text-[13px] text-fg shadow-xl',
            t.kind === 'error' ? 'border-err/60 border-l-4 border-l-err' : 'border-line'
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
