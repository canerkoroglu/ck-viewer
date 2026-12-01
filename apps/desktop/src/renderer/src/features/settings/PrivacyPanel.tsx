import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { native } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { reportError } from '../../lib/report'
import { Button, IconButton, Toggle } from '../../components/ui'
import { Field, Group } from './parts'
import { parseEgressRows, summarizeEgress, type Egress } from './privacy'
import { setSetting, useSettings } from './useSettings'
import { CrashReportsGroup } from './CrashReports'
import { HiddenLockGroup } from '../privacy'
import { getLocale, t } from '@shared/i18n'

/** Settings › Privacy: offline mode, what stays local, and the network activity log. */
export function PrivacyPanel() {
  const s = useSettings()
  const [log, setLog] = useState<Egress[] | null>(null)
  const [showAll, setShowAll] = useState(false)
  const load = useCallback(
    () =>
      void native('app.egressLog', { limit: 2000 })
        .then((rows) => setLog(parseEgressRows(rows)))
        .catch((e: unknown) => {
          reportError('app.egressLog', e)
          setLog([])
        }),
    []
  )
  useEffect(load, [load])

  const summary = useMemo(() => summarizeEgress(log ?? []), [log])

  return (
    <>
      <Group title={t('settings.privacy.network')}>
        <Field label={t('settings.privacy.offline')} description={t('settings.privacy.offlineDesc')}>
          <Toggle
            label={t('settings.privacy.offline')}
            checked={s?.['privacy.offline'] ?? false}
            disabled={!s}
            onChange={(v) => void setSetting('privacy.offline', v)}
          />
        </Field>
      </Group>
      <HiddenLockGroup />
      <CrashReportsGroup />
      <Group title={t('settings.privacy.neverLeaves')}>
        <div className="flex gap-3 px-4 py-3 text-[12px] leading-[1.55] text-muted">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-ok" />
          <ul className="list-disc space-y-0.5 pl-4">
            <li>{t('settings.privacy.local1')}</li>
            <li>{t('settings.privacy.local2')}</li>
            <li>{t('settings.privacy.local3')}</li>
            <li>{t('settings.privacy.local4')}</li>
          </ul>
        </div>
        <div className="px-4 py-3 text-[12px] leading-[1.55] text-muted">{t('settings.privacy.traffic')}</div>
      </Group>
      <Group
        title={t('settings.privacy.log')}
        right={
          <IconButton label={t('settings.privacy.refreshLog')} onClick={load}>
            <RefreshCw size={13} />
          </IconButton>
        }
      >
        {log && !log.length && <Field label={t('settings.privacy.noRequests')} description={t('settings.privacy.noRequestsDesc')} />}
        {summary.length > 0 && (
          <table className="w-full text-[12px]">
            <thead className="text-left text-[11px] text-muted">
              <tr className="border-b border-line">
                <th className="px-4 py-1.5 font-medium">{t('settings.privacy.host')}</th>
                <th className="px-2 py-1.5 font-medium">{t('settings.privacy.purpose')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t('settings.privacy.requests')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t('settings.privacy.received')}</th>
                <th className="px-4 py-1.5 text-right font-medium">{t('settings.privacy.last')}</th>
              </tr>
            </thead>
            <tbody className="tabular">
              {summary.map((r) => (
                <tr key={`${r.host}-${r.purpose}`} className="border-b border-line/50 last:border-0">
                  <td className="px-4 py-1.5">{r.host}</td>
                  <td className="px-2 py-1.5 text-muted">{r.purpose}</td>
                  <td className="px-2 py-1.5 text-right">{fmtCount(r.n)}</td>
                  <td className="px-2 py-1.5 text-right">{fmtBytes(r.bytes)}</td>
                  <td className="px-4 py-1.5 text-right text-muted">{new Date(r.last).toLocaleString(getLocale())}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {log && log.length > 0 && (
          <div className="px-4 py-2">
            <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}>
              {showAll ? t('settings.privacy.hideRequests') : t('settings.privacy.showRequests', { count: Math.min(log.length, 300) })}
            </Button>
            {showAll && (
              <div className="mt-1 max-h-72 overflow-auto font-mono text-[11px] text-muted">
                {log.slice(0, 300).map((r, i) => (
                  <div key={i} className="flex gap-3 py-px">
                    <span className="w-40 shrink-0">{new Date(r.t).toLocaleString(getLocale())}</span>
                    <span className="w-10 shrink-0">{r.status}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {r.host} · {r.purpose}
                    </span>
                    <span className="w-16 shrink-0 text-right">{fmtBytes(r.bytes)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Group>
    </>
  )
}
