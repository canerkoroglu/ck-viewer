import { useState } from 'react'
import { Save, Sparkles } from 'lucide-react'
import type { SelectionDTO } from '@shared/types'
import { PayloadFieldsSchema, type AnalysisResultDTO, type PayloadFields } from '@shared/contract/llm'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Sheet } from '../../components/ui'
import { Field } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { usable, useProviders } from './providers'
import { PayloadToggles, ProviderPicker } from './payload'
import { NoProvider } from './RunSheet'

/** "Analyze selected photos" (LLM-05): a question about up to 8 photos; the answer can be saved as a description. */

const MAX = 8

function AnalyzeSheet({ sel, count, onClose }: { sel: SelectionDTO; count: number; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const list = usable(all, defaultId, true)
  const [picked, setPicked] = useState<number | null>(null)
  const providerId = picked ?? list[0]?.id ?? null
  const [fields, setFields] = useState<PayloadFields>(PayloadFieldsSchema.parse({}))
  const [prompt, setPrompt] = useState('')
  const [lang, setLang] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AnalysisResultDTO | null>(null)
  const [saved, setSaved] = useState(false)
  const toast = useApp((s) => s.toast)

  const run = async () => {
    if (providerId === null || !prompt.trim()) return
    setBusy(true)
    try {
      const r = await rpc('llm.analyze', { sel, providerId, prompt: prompt.trim(), fields, lang: lang.trim() || undefined })
      if (r.denied) toast('Nothing was sent', 'info')
      else if (!r.text) toast(r.message, 'error')
      else {
        setResult(r)
        setSaved(false)
      }
    } catch (e) {
      toastError(e, 'llm.analyze')
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!result?.analysisId) return
    try {
      const r = await rpc('llm.saveAnalysis', { analysisId: result.analysisId })
      setSaved(true)
      toast(`Saved as AI description of ${r.count} photo${r.count === 1 ? '' : 's'}`, 'success')
    } catch (e) {
      toastError(e, 'llm.saveAnalysis')
    }
  }

  const n = Math.min(count, MAX)
  return (
    <Sheet
      title="Analyze Photos with AI"
      onClose={() => !busy && onClose()}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {result ? 'Close' : 'Cancel'}
          </Button>
          {result?.analysisId && (
            <Button disabled={saved} onClick={() => void save()}>
              <Save size={13} /> {saved ? 'Saved' : 'Save as Description'}
            </Button>
          )}
          <Button variant="primary" disabled={busy || providerId === null || !prompt.trim()} onClick={() => void run()}>
            <Sparkles size={13} /> {busy ? 'Analyzing…' : result ? 'Ask Again' : `Analyze ${n} ${n === 1 ? 'Photo' : 'Photos'}`}
          </Button>
        </>
      }
    >
      {list.length === 0 ? (
        <NoProvider vision />
      ) : (
        <>
          <Field label="Question">
            <textarea
              autoFocus
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Which of these is the sharpest portrait? What could improve the composition?"
              className="w-full resize-none rounded-md border border-line bg-bg px-2 py-1.5 text-[13px] text-fg outline-none placeholder:text-faint focus:border-accent"
            />
          </Field>
          {result?.text && (
            <div className="mb-3 rounded-md border border-dashed border-accent/60 p-3">
              <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
                <Sparkles size={11} className="text-accent" /> AI answer · {result.message}
              </div>
              <p className="whitespace-pre-wrap text-[13px] leading-snug">{result.text}</p>
            </div>
          )}
          <ProviderPicker list={list} value={providerId} onChange={setPicked} />
          <Field label="Language">
            <Input className="w-full" value={lang} onChange={(e) => setLang(e.target.value)} placeholder="model default" />
          </Field>
          <PayloadToggles
            title={`Send with the ${n === 1 ? 'photo' : `${n} photos`} (≤ 1024 px JPEG, embedded metadata removed)`}
            fields={fields}
            onChange={setFields}
          />
          {count > MAX && <p className="mt-2 text-xs text-warn">Only the first {MAX} selected photos are sent.</p>}
        </>
      )}
    </Sheet>
  )
}

export function openAnalyzeSheet(sel: SelectionDTO, count: number): void {
  openSheet((close) => <AnalyzeSheet sel={sel} count={count} onClose={close} />)
}
