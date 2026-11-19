import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DatabaseBackup, FileCheck2, Globe, KeyRound, Shield, ShieldAlert, ShieldCheck, WifiOff } from 'lucide-react'
import type { Settings } from '@shared/contract'
import type { PeopleSummaryDTO } from '@shared/contract/people'
import type { XmpStatusDTO } from '@shared/contract/tags'
import { native, onEvent, rpc } from '../lib/rpc'
import { logged, toastError } from '../lib/report'
import { fmtCount } from '../lib/format'
import { Button, cx } from './ui'
import { t } from '@shared/i18n'

/** Status-bar "What's safe" indicator: sidecars, backups, offline switch, face-data encryption, network use today. */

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
  if (min < 2) return t('shell.safety.justNow')
  if (min < 60) return t('shell.safety.minAgo', { n: min })
  const h = Math.round(min / 60)
  if (h < 24) return t('shell.safety.hAgo', { n: h })
  const d = Math.round(h / 24)
  return d === 1 ? t('shell.safety.yesterday') : t('shell.safety.daysAgo', { n: d })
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
      title: failed
        ? t('shell.safety.xmpFailed', { count: fmtCount(failed) })
        : pending
          ? t('shell.safety.xmpPending', { count: fmtCount(pending) })
          : t('shell.safety.xmpOk'),
      detail: failed ? t('shell.safety.xmpFailedBody') : t('shell.safety.xmpOkBody'),
      action: failed || pending ? { label: t('shell.safety.syncNow'), run: () => rpc('xmp.syncNow', {}) } : undefined
    })
  } else if (d.settings) {
    rows.push({
      key: 'xmp',
      icon: <FileCheck2 size={13} />,
      tone: 'info',
      title: t('shell.safety.catalogOnly'),
      detail: t('shell.safety.catalogOnlyBody')
    })
  }
  const schedule = d.settings?.['backup.schedule'] ?? 'daily'
  const maxAge = schedule === 'weekly' ? 8 * DAY : 2 * DAY
  const stale = d.lastBackup === null || Date.now() - d.lastBackup > maxAge
  rows.push({
    key: 'backup',
    icon: <DatabaseBackup size={13} />,
    tone: stale ? 'warn' : 'ok',
    title: d.lastBackup ? t('shell.safety.backedUp', { ago: fmtAgo(d.lastBackup) }) : t('shell.safety.noBackup'),
    detail: schedule === 'off' ? t('shell.safety.backupOff') : schedule === 'weekly' ? t('shell.safety.backupWeekly') : t('shell.safety.backupDaily'),
    action: stale ? { label: t('shell.safety.backUpNow'), run: () => rpc('fileops.backupNow', {}) } : undefined
  })
  const offline = d.settings?.['privacy.offline'] ?? false
  rows.push({
    key: 'offline',
    icon: offline ? <WifiOff size={13} /> : <Globe size={13} />,
    tone: offline ? 'ok' : 'info',
    title: offline ? t('shell.safety.offlineOn') : t('shell.safety.offlineOff'),
    detail: offline ? t('shell.safety.offlineOnBody') : t('shell.safety.offlineOffBody')
  })
  if (d.faces?.enabled) {
    const e = d.faces.encryption
    const plain = e.plain > 0
    rows.push({
      key: 'faces',
      icon: <KeyRound size={13} />,
      tone: e.enabled && e.keyAvailable && !plain ? 'ok' : 'warn',
      title: !e.enabled
        ? t('shell.safety.facesPlain')
        : !e.keyAvailable
          ? t('shell.safety.facesNoKey')
          : plain
            ? t('shell.safety.facesEncrypting', { count: fmtCount(e.plain) })
            : t('shell.safety.facesOk'),
      detail: e.enabled ? t('shell.safety.facesOkBody') : t('shell.safety.facesPlainBody')
    })
  }
  if (d.requestsToday !== null) {
    rows.push({
      key: 'net',
      icon: <Globe size={13} />,
      tone: 'info',
      title: d.requestsToday ? t('shell.safety.requests', { n: d.requestsToday, count: fmtCount(d.requestsToday) }) : t('shell.safety.noRequests'),
      detail: t('shell.safety.requestsBody')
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
    const at = Date.parse(r.t)
    if (at < since) break // newest first
    n++
  }
  return n
}

function useSafety(): [SafetyData, () => void] {
  const [d, setD] = useState<SafetyData>({ xmp: null, lastBackup: null, settings: null, faces: null, requestsToday: null })
  // Each source is optional: a failing one just drops its row.
  const load = useCallback(() => {
    void Promise.all([
      rpc('xmp.status', {}).catch(logged('safety.xmp', null)),
      rpc('fileops.backups', {}).catch(logged('safety.backups', null)),
      rpc('settings.getAll', {}).catch(logged('safety.settings', null)),
      rpc('people.summary', {}).catch(logged('safety.faces', null)),
      native('app.egressLog', { limit: 5000 }).catch(logged('safety.egress', null))
    ]).then(([xmp, backups, settings, faces, log]) =>
      setD({
        xmp,
        lastBackup: backups?.length ? Math.max(...backups.map((b) => b.createdAt)) : null,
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

export function SafetyIndicator() {
  const [data, reload] = useSafety()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const rows = safetyRows(data)
  const warn = rows.some((r) => r.tone === 'warn')
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])
  const loading = !data.settings
  const Icon = loading ? Shield : warn ? ShieldAlert : ShieldCheck
  return (
    <div ref={ref} className="relative flex items-center" data-tour="safety">
      <button
        aria-label={warn ? t('shell.safety.needsAttention') : t('shell.safety.allGood')}
        title={t('shell.safety.title')}
        aria-expanded={open}
        onClick={() => {
          if (!open) reload()
          setOpen(!open)
        }}
        className={cx('flex items-center gap-1 hover:text-fg', !loading && (warn ? 'text-warn' : 'text-ok'))}
      >
        <Icon size={12} />
        <span>{loading ? t('shell.safety.safety') : warn ? t('shell.safety.check') : t('shell.safety.safe')}</span>
      </button>
      {open && (
        <div
          className="absolute bottom-6 right-0 z-40 w-[380px] rounded-lg border border-line bg-panel p-3 text-[12px] text-fg shadow-2xl"
          role="dialog"
          aria-label={t('shell.safety.title')}
        >
          <div className="mb-2 font-semibold">{t('shell.safety.title')}</div>
          <div className="space-y-2.5">
            {rows.map(({ key, tone, icon, title, detail, action }) => (
              <div key={key} className="flex gap-2">
                <span className={cx('mt-px shrink-0', tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : 'text-muted')}>{icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{title}</div>
                  <div className="leading-snug text-muted">{detail}</div>
                </div>
                {action && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void Promise.resolve(action.run())
                        .then(() => reload())
                        .catch((e: unknown) => toastError(e, `safety.${key}`))
                    }
                  >
                    {action.label}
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
