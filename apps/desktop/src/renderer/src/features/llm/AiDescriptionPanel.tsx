import { useEffect, useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { AiDescriptionDTO } from '@shared/contract/llm'
import type { InspectorProps } from '../types'
import { onEvent, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { Button, IconButton, Section, cx } from '../../components/ui'
import { openRunSheet } from './RunSheet'
import { useProviders } from './providers'

const NONE: AiDescriptionDTO[] = []

/** Inspector › AI description (UI_UX §4.10 #5): suggested descriptions, visually marked as AI output. */
export function AiDescriptionPanel({ detail, count }: InspectorProps) {
  // Keyed by photo so a late answer (or the previous photo's list) never shows under another photo.
  const [loaded, setLoaded] = useState<{ photoId: number; items: AiDescriptionDTO[] } | null>(null)
  const hasProviders = useProviders((s) => s.list.some((p) => p.enabled && p.params.vision))
  const id = detail?.id ?? null
  const items = loaded && loaded.photoId === id ? loaded.items : NONE
  useEffect(() => {
    if (id === null) return
    const load = () =>
      void rpc('llm.descriptions', { photoId: id })
        .then((r) => setLoaded({ photoId: id, items: r }))
        .catch((e: unknown) => {
          reportError('llm.descriptions', e)
          setLoaded({ photoId: id, items: [] })
        })
    load()
    return onEvent('llm.changed', load)
  }, [id])

  if (!detail || count > 1 || (!items.length && !hasProviders)) return null

  const use = async (d: AiDescriptionDTO) => {
    try {
      const r = await rpc('llm.useDescription', { id: d.id })
      useApp.getState().toast(r.label, 'success', { label: 'Undo', run: () => void undoAction() })
    } catch (e) {
      toastError(e, 'llm.useDescription')
    }
  }

  return (
    <Section title="AI Description">
      {items.length === 0 && (
        <Button size="sm" onClick={() => openRunSheet('describe', { include: [detail.id] })}>
          <Sparkles size={12} /> Describe This Photo…
        </Button>
      )}
      <div className="space-y-2">
        {items.map((d) => (
          <div key={d.id} className={cx('rounded-md border border-dashed p-2', d.status === 'accepted' ? 'border-line' : 'border-accent/60')}>
            <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
              <Sparkles size={11} className="text-accent" />
              <span
                className="min-w-0 flex-1 truncate"
                title={`${d.modelId}${d.modelVersion ? ` (${d.modelVersion})` : ''} via ${d.providerName ?? 'removed provider'} · ${d.origin} · confidence: ${d.confidence === null ? 'not reported by provider' : `${Math.round(d.confidence * 100)}%`} · ${new Date(d.createdAt).toLocaleString()}`}
              >
                {d.kind === 'detailed' ? 'Detailed' : 'Caption'} · {d.modelId}
                {d.providerName ? ` · ${d.providerName}` : ''} · {d.origin === 'cloud' ? 'cloud' : 'local'}
              </span>
              {d.status === 'accepted' && <Check size={11} className="text-ok" aria-label="Used as caption" />}
              <IconButton
                label="Dismiss"
                onClick={() => void rpc('llm.rejectDescription', { id: d.id }).catch((e: unknown) => toastError(e, 'llm.rejectDescription'))}
              >
                <X size={11} />
              </IconButton>
            </div>
            <p className="text-[12px] leading-snug">{d.text}</p>
            {d.status !== 'accepted' && detail.caption !== d.text && (
              <Button size="sm" className="mt-1.5" onClick={() => void use(d)}>
                Use as Caption
              </Button>
            )}
          </div>
        ))}
      </div>
      {items.length > 0 && hasProviders && (
        <button className="mt-2 text-[11px] text-accent hover:underline" onClick={() => openRunSheet('describe', { include: [detail.id] })}>
          Describe again…
        </button>
      )}
    </Section>
  )
}
