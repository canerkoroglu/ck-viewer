import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { SelectionDTO } from '@shared/types'
import { PayloadFieldsSchema, type CollectionScope, type PayloadFields, type SummaryResultDTO } from '@shared/contract/llm'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'
import { Button, Input, Sheet } from '../../components/ui'
import { Field, Select, ToggleRow } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { usable, useProviders } from './providers'
import { PayloadToggles, ProviderPicker } from './payload'
import { NoProvider, selectionSize } from './RunSheet'

/** "Summarize this collection" (LLM-05): album / smart album / event (saved, shown above the grid) or a selection. */

export type SummaryTarget = CollectionScope | { kind: 'selection'; sel: SelectionDTO }

function SummarySheet({ target, name, onClose }: { target: SummaryTarget; name: string; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const [thumbs, setThumbs] = useState(false)
  const [count, setCount] = useState(3)
  const list = usable(all, defaultId, thumbs)
  const [picked, setPicked] = useState<number | null>(null)
  const providerId = list.some((p) => p.id === picked) ? picked : (list[0]?.id ?? null)
  const [fields, setFields] = useState<PayloadFields>(PayloadFieldsSchema.parse({}))
  const [lang, setLang] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SummaryResultDTO | null>(null)
  const visionAvailable = all.some((p) => p.enabled && p.params.vision)

  const run = async () => {
    if (providerId === null) return
    setBusy(true)
    try {
      const r = await rpc('llm.summarize', { providerId, target, fields, images: thumbs ? count : 0, lang: lang.trim() || undefined })
      if (r.denied) useApp.getState().toast('Nothing was sent', 'info')
      else setResult(r)
    } catch (e) {
      toastError(e, 'llm.summarize')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      title="Summarize with AI"
      onClose={() => !busy && onClose()}
      width={540}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || providerId === null} onClick={() => void run()}>
              <Sparkles size={13} /> {busy ? 'Summarizing…' : 'Summarize'}
            </Button>
          </>
        )
      }
    >
      {result?.text ? (
        <div className="rounded-md border border-dashed border-accent/60 p-3">
          <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
            <Sparkles size={11} className="text-accent" /> AI summary of {name} · {result.photoCount} photos
          </div>
          <p className="whitespace-pre-wrap text-[13px] leading-snug">{result.text}</p>
          <p className="mt-2 text-[11px] text-faint">
            {result.saved ? 'Saved — shown above the grid when you open it.' : 'Not saved: a selection is not a collection.'}
          </p>
        </div>
      ) : list.length === 0 ? (
        <NoProvider vision={thumbs} />
      ) : (
        <>
          <p className="mb-3 text-[13px]">{name}</p>
          <ProviderPicker list={list} value={providerId} onChange={setPicked} />
          <Field label="Language">
            <Input className="w-full" value={lang} onChange={(e) => setLang(e.target.value)} placeholder="model default" />
          </Field>
          <PayloadToggles title="Statistics built from (counts, date spread, top values — no single photo’s details)" fields={fields} onChange={setFields} />
          <div className="mt-2 flex items-center gap-2">
            <div className="flex-1">
              <ToggleRow
                label="Include a few representative photos"
                hint={visionAvailable ? 'Small JPEGs (≤ 512 px, metadata removed), sent only after you confirm.' : 'Needs a provider with vision turned on.'}
                checked={thumbs}
                onChange={(v) => visionAvailable && setThumbs(v)}
              />
            </div>
            {thumbs && (
              <Select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </>
      )}
    </Sheet>
  )
}

export function openSummarySheet(target: SummaryTarget, name: string): void {
  openSheet((close) => <SummarySheet target={target} name={name} onClose={close} />)
}

/** Summarize the open album / smart album / event, else the selection. Returns false when neither applies. */
export function summarizeCurrent(): boolean {
  const st = useApp.getState()
  const src = st.nav.source
  if (st.nav.view === 'browse' && (src.kind === 'album' || src.kind === 'smart' || src.kind === 'event')) {
    openSummarySheet({ kind: src.kind, id: src.id }, st.nav.label)
    return true
  }
  const sel = selectionDto(st)
  if (!sel) return false
  openSummarySheet({ kind: 'selection', sel }, `${selectionSize(sel)} selected photos`)
  return true
}
