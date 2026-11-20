import { useEffect, useState } from 'react'
import { Check, Cpu, ScanText, Sparkles, X } from 'lucide-react'
import type { LocalTextDTO } from '@shared/contract/ai'
import { getLocale, t } from '@shared/i18n'
import type { InspectorProps } from '../types'
import { onEvent, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'
import { Button, IconButton, Section, cx } from '../../components/ui'
import { mac, runVision, useVision } from './actions'

const NONE: LocalTextDTO[] = []

/**
 * Inspector › On this Mac (AI-05/06): the local caption and the recognised text of the focused photo, marked as AI
 * output with their provenance (model, version, date); use the caption as the photo's caption, or dismiss either.
 */
export function LocalTextPanel({ detail, count }: InspectorProps) {
  const [loaded, setLoaded] = useState<{ photoId: number; items: LocalTextDTO[] } | null>(null)
  const installed = useVision((s) => s.status?.installed ?? false)
  const id = detail?.id ?? null
  const items = loaded && loaded.photoId === id ? loaded.items : NONE
  useEffect(() => {
    if (id === null) return
    const load = () =>
      void rpc('ai.vision.texts', { photoId: id })
        .then((r) => setLoaded({ photoId: id, items: r }))
        .catch((e: unknown) => {
          reportError('ai.vision.texts', e)
          setLoaded({ photoId: id, items: [] })
        })
    load()
    const offs = [
      onEvent('photo.changed', ({ ids }) => {
        if (ids.includes(id)) load()
      }),
      onEvent('llm.changed', load)
    ]
    return () => offs.forEach((o) => o())
  }, [id])

  if (!detail || count > 1 || detail.mt === 'video' || (!items.length && !installed)) return null
  const caption = items.find((d) => d.kind !== 'ocr_text')
  const text = items.find((d) => d.kind === 'ocr_text')

  const use = async (d: LocalTextDTO) => {
    try {
      const r = await rpc('llm.useDescription', { id: d.id })
      useApp.getState().toast(r.label, 'success', { label: t('common.undo'), run: () => void undoAction() })
    } catch (e) {
      toastError(e, 'llm.useDescription')
    }
  }
  const dismiss = (d: LocalTextDTO) => void rpc('llm.rejectDescription', { id: d.id }).catch((e: unknown) => toastError(e, 'llm.rejectDescription'))

  const card = (d: LocalTextDTO) => (
    <div key={d.id} className={cx('rounded-md border border-dashed p-2', d.status === 'accepted' ? 'border-line' : 'border-accent/60')}>
      <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
        {d.kind === 'ocr_text' ? <ScanText size={11} className="text-accent" /> : <Sparkles size={11} className="text-accent" />}
        <span
          className="min-w-0 flex-1 truncate"
          title={t('ai.vision.provenance', {
            model: d.modelName,
            version: d.modelVersion ?? '—',
            date: new Date(d.createdAt).toLocaleString(getLocale()),
            mac
          })}
        >
          {t(d.kind === 'ocr_text' ? 'ai.vision.kind.ocr' : d.kind === 'detailed' ? 'ai.vision.kind.detailed' : 'ai.vision.kind.caption')} · {d.modelName}
        </span>
        {d.status === 'accepted' && <Check size={11} className="text-ok" aria-label={t('ai.vision.usedAsCaption')} />}
        <IconButton label={t('ai.vision.dismiss')} onClick={() => dismiss(d)}>
          <X size={11} />
        </IconButton>
      </div>
      <p className={cx('text-[12px] leading-snug', d.kind === 'ocr_text' && 'whitespace-pre-line font-mono text-[11px]')}>{d.text}</p>
      {d.kind !== 'ocr_text' && d.status !== 'accepted' && detail.caption !== d.text && (
        <Button size="sm" className="mt-1.5" onClick={() => void use(d)}>
          {t('ai.vision.useAsCaption')}
        </Button>
      )}
    </div>
  )

  return (
    <Section title={t('ai.vision.panelTitle', { mac })}>
      <div className="space-y-2">
        {caption && card(caption)}
        {text && card(text)}
      </div>
      {installed && (
        <div className={cx('flex flex-wrap gap-1.5', items.length > 0 && 'mt-2')}>
          <Button size="sm" variant="ghost" onClick={() => void runVision('caption', [detail.id])}>
            <Cpu size={12} /> {t(caption ? 'ai.vision.describeAgain' : 'ai.vision.describe', { mac })}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void runVision('ocr', [detail.id])}>
            <ScanText size={12} /> {t(text ? 'ai.vision.recognizeAgain' : 'ai.vision.recognize')}
          </Button>
        </div>
      )}
    </Section>
  )
}
