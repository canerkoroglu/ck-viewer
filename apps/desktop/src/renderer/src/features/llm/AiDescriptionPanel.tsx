import { useCallback, useEffect, useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { AiDescriptionDTO } from '@shared/contract/llm'
import type { InspectorProps } from '../types'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { Button, IconButton, Section, cx } from '../../components/ui'
import { openRunSheet } from './RunSheet'
import { useProviders } from './providers'

/** Inspector › AI description (UI_UX §4.10 #5): suggested descriptions, visually marked as AI output. */
export function AiDescriptionPanel({ detail, count }: InspectorProps) {
  const [items, setItems] = useState<AiDescriptionDTO[]>([])
  const hasProviders = useProviders((s) => s.list.some((p) => p.enabled && p.params.vision))
  const id = detail?.id ?? null
  const load = useCallback(() => {
    if (id === null) return setItems([])
    void rpc('llm.descriptions', { photoId: id })
      .then(setItems)
      .catch(() => setItems([]))
  }, [id])
  useEffect(() => {
    load()
    return onEvent('llm.changed', load)
  }, [load])

  if (!detail || count > 1 || (!items.length && !hasProviders)) return null
  const toast = useApp.getState().toast

  const use = async (d: AiDescriptionDTO) => {
    try {
      const r = await rpc('llm.useDescription', { id: d.id })
      toast(r.label, 'success', { label: 'Undo', run: () => void undoAction() })
    } catch (e) {
      toast(errMessage(e), 'error')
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
              <span className="min-w-0 flex-1 truncate" title={`${d.modelId} via ${d.providerName ?? 'removed provider'} (${d.origin})`}>
                {d.kind === 'detailed' ? 'Detailed' : 'Caption'} · {d.modelId}
                {d.providerName ? ` · ${d.providerName}` : ''} · {d.origin === 'cloud' ? 'cloud' : 'local'}
              </span>
              {d.status === 'accepted' && <Check size={11} className="text-ok" aria-label="Used as caption" />}
              <IconButton label="Dismiss" onClick={() => void rpc('llm.rejectDescription', { id: d.id }).catch((e) => toast(errMessage(e), 'error'))}>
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
