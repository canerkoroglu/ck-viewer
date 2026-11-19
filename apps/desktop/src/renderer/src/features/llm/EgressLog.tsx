import { useEffect, useState } from 'react'
import type { EgressRowDTO } from '@shared/contract/llm'
import { t, type MessageKey } from '@shared/i18n'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, cx } from '../../components/ui'
import { fmtDate } from '../fileops/form'

/** Settings › AI Providers › Egress log (LLM-06): every request sent to a provider, paged and exportable. */

const PURPOSE: Record<string, MessageKey> = {
  describe: 'llm.egress.purpose.describe',
  tags: 'llm.egress.purpose.tags',
  rewrite: 'llm.egress.purpose.rewrite',
  test: 'llm.egress.purpose.test',
  ask: 'llm.egress.purpose.ask',
  summary: 'llm.egress.purpose.summary',
  analyze: 'llm.egress.purpose.analyze'
}
const CONSENT: Record<string, MessageKey> = {
  per_request: 'llm.egress.consent.per_request',
  session: 'llm.egress.consent.session',
  local_first_use: 'llm.egress.consent.local_first_use',
  not_required: 'llm.egress.consent.not_required',
  denied: 'llm.egress.consent.denied'
}
const PAGE = 50

export function EgressLog() {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<{ total: number; rows: EgressRowDTO[] }>({ total: 0, rows: [] })
  const toast = useApp((s) => s.toast)
  useEffect(() => {
    const load = () =>
      void rpc('llm.egressLog', { limit: PAGE, offset: page * PAGE })
        .then(setData)
        .catch(logged('llm.egressLog'))
    load()
    return onEvent('llm.changed', load)
  }, [page])
  const exportLog = async () => {
    const dest = await native('dialog.openFile', { title: t('llm.egress.exportDialog'), directory: true })
    if (!dest) return
    try {
      const r = await rpc('llm.exportEgressLog', { destToken: dest.token })
      toast(t('llm.egress.exported', { count: r.count, path: r.path }), 'success')
    } catch (e) {
      toastError(e, 'llm.exportEgressLog')
    }
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold">{t('llm.egress.title')}</h3>
        <span className="text-xs text-muted">{t('llm.egress.requests', { count: data.total })}</span>
        <Button size="sm" disabled={!data.total} onClick={() => void exportLog()}>
          {t('llm.egress.export')}
        </Button>
      </div>
      <p className="mb-2 text-xs text-muted">{t('llm.egress.intro')}</p>
      <div className="max-h-80 overflow-auto rounded-md border border-line text-[11px]">
        {data.rows.length === 0 && <div className="px-3 py-2 text-faint">{t('llm.egress.empty')}</div>}
        {data.rows.map((r) => (
          <div key={r.id} className="flex gap-2 border-b border-line/50 px-3 py-1 last:border-b-0">
            <span className="w-32 shrink-0 text-muted">{fmtDate(r.createdAt)}</span>
            <span className="w-28 shrink-0 truncate" title={r.providerName}>
              {r.providerName}
            </span>
            <span className="w-24 shrink-0">{r.purpose in PURPOSE ? t(PURPOSE[r.purpose]) : r.purpose}</span>
            <span className="min-w-0 flex-1 truncate text-muted" title={r.fields.join(', ')}>
              {r.photoCount ? t('llm.egress.photos', { count: r.photoCount }) : ''}
              {r.fields.join(', ') || '—'}
            </span>
            <span className="w-14 shrink-0 text-right text-muted">{fmtBytes(r.bytesSent)}</span>
            <span className="w-20 shrink-0 text-muted">{r.consent in CONSENT ? t(CONSENT[r.consent]) : r.consent}</span>
            <span
              className={cx('w-24 shrink-0 truncate', r.status === 'ok' ? 'text-ok' : r.status.startsWith('ok') ? 'text-muted' : 'text-err')}
              title={r.status}
            >
              {r.status}
            </span>
          </div>
        ))}
      </div>
      {data.total > PAGE && (
        <div className="mt-1 flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
            {t('llm.egress.newer')}
          </Button>
          <Button size="sm" variant="ghost" disabled={(page + 1) * PAGE >= data.total} onClick={() => setPage(page + 1)}>
            {t('llm.egress.older')}
          </Button>
        </div>
      )}
    </div>
  )
}
