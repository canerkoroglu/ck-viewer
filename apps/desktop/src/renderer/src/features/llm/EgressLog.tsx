import { useEffect, useState } from 'react'
import type { EgressRowDTO } from '@shared/contract/llm'
import { native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, cx } from '../../components/ui'
import { fmtDate } from '../fileops/form'

/** Settings › AI Providers › Egress log (LLM-06): every request sent to a provider, paged and exportable. */

const PURPOSE: Record<string, string> = {
  describe: 'Describe',
  tags: 'Suggest tags',
  rewrite: 'Rewrite search',
  test: 'Test',
  ask: 'Ask library',
  summary: 'Summarize',
  analyze: 'Analyze photos'
}
const CONSENT: Record<string, string> = {
  per_request: 'Asked',
  session: 'Session',
  local_first_use: 'Local (confirmed)',
  not_required: 'Local',
  denied: 'Declined'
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
    const t = await native('dialog.openFile', { title: 'Export the AI egress log to…', directory: true })
    if (!t) return
    try {
      const r = await rpc('llm.exportEgressLog', { destToken: t.token })
      toast(`Exported ${r.count} entries to ${r.path}`, 'success')
    } catch (e) {
      toastError(e, 'llm.exportEgressLog')
    }
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold">Egress log</h3>
        <span className="text-xs text-muted">{data.total} requests</span>
        <Button size="sm" disabled={!data.total} onClick={() => void exportLog()}>
          Export…
        </Button>
      </div>
      <p className="mb-2 text-xs text-muted">
        Every request to an AI provider — what was sent, how much, and under which consent. Nothing is sent without appearing here.
      </p>
      <div className="max-h-80 overflow-auto rounded-md border border-line text-[11px]">
        {data.rows.length === 0 && <div className="px-3 py-2 text-faint">No requests yet.</div>}
        {data.rows.map((r) => (
          <div key={r.id} className="flex gap-2 border-b border-line/50 px-3 py-1 last:border-b-0">
            <span className="w-32 shrink-0 text-muted">{fmtDate(r.createdAt)}</span>
            <span className="w-28 shrink-0 truncate" title={r.providerName}>
              {r.providerName}
            </span>
            <span className="w-24 shrink-0">{PURPOSE[r.purpose] ?? r.purpose}</span>
            <span className="min-w-0 flex-1 truncate text-muted" title={r.fields.join(', ')}>
              {r.photoCount ? `${r.photoCount} ${r.photoCount === 1 ? 'photo' : 'photos'} · ` : ''}
              {r.fields.join(', ') || '—'}
            </span>
            <span className="w-14 shrink-0 text-right text-muted">{fmtBytes(r.bytesSent)}</span>
            <span className="w-20 shrink-0 text-muted">{CONSENT[r.consent] ?? r.consent}</span>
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
            Newer
          </Button>
          <Button size="sm" variant="ghost" disabled={(page + 1) * PAGE >= data.total} onClick={() => setPage(page + 1)}>
            Older
          </Button>
        </div>
      )}
    </div>
  )
}
