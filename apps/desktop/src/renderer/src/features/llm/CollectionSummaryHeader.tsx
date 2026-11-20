import { useEffect, useState } from 'react'
import { RefreshCw, Sparkles, X } from 'lucide-react'
import type { CollectionScope, CollectionSummaryDTO } from '@shared/contract/llm'
import { getLocale, t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { IconButton } from '../../components/ui'
import { useProviders } from './providers'
import { openSummarySheet } from './SummarySheet'

/** AI summary of the open album / smart album / event (LLM-05), above the grid; visually marked as AI output. */
export function CollectionSummaryHeader() {
  const view = useApp((s) => s.nav.view)
  const source = useApp((s) => s.nav.source)
  const label = useApp((s) => s.nav.label)
  const canRun = useProviders((s) => s.list.some((p) => p.enabled))
  const kind = view === 'browse' && (source.kind === 'album' || source.kind === 'smart' || source.kind === 'event') ? source.kind : null
  const id = kind && 'id' in source ? source.id : null
  const key = kind && id !== null ? `${kind}:${id}` : null
  // Keyed by scope so a late answer never shows under another collection.
  const [loaded, setLoaded] = useState<{ key: string; summary: CollectionSummaryDTO | null } | null>(null)

  useEffect(() => {
    if (!kind || id === null) return
    const k = `${kind}:${id}`
    const load = () =>
      void rpc('llm.summary', { scope: { kind, id } })
        .then((summary) => setLoaded({ key: k, summary }))
        .catch((e: unknown) => {
          reportError('llm.summary', e)
          setLoaded({ key: k, summary: null })
        })
    load()
    return onEvent('llm.changed', load)
  }, [kind, id])

  const s = loaded?.key === key ? loaded.summary : null
  if (!kind || id === null || !s) return null
  const scope: CollectionScope = { kind, id }
  return (
    <div className="flex items-start gap-2 border-b border-line bg-panel px-3 py-2">
      <Sparkles size={12} className="mt-0.5 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] leading-snug text-fg">{s.text}</p>
        <div
          className="mt-0.5 text-[11px] text-faint"
          title={t('llm.summary.headerTitle', { model: s.modelId, provider: s.providerName ?? t('llm.removedProvider'), origin: s.origin })}
        >
          {t('llm.summary.header', {
            model: s.modelId,
            origin: t(s.origin === 'cloud' ? 'llm.origin.cloud' : 'llm.origin.local'),
            count: s.photoCount,
            date: new Date(s.createdAt).toLocaleDateString(getLocale())
          })}
        </div>
      </div>
      {canRun && (
        <IconButton label={t('llm.summary.again')} onClick={() => openSummarySheet(scope, label)}>
          <RefreshCw size={12} />
        </IconButton>
      )}
      <IconButton
        label={t('llm.summary.remove')}
        onClick={() => void rpc('llm.deleteSummary', { scope }).catch((e: unknown) => toastError(e, 'llm.deleteSummary'))}
      >
        <X size={12} />
      </IconButton>
    </div>
  )
}
