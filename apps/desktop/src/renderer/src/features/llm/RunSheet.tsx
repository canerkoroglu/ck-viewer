import { useEffect, useState } from 'react'
import { Cloud, HardDrive, Sparkles } from 'lucide-react'
import type { SelectionDTO } from '@shared/types'
import { PayloadFieldsSchema, type LlmProviderDTO, type PayloadFields } from '@shared/contract/llm'
import { onEvent, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet, Tabs } from '../../components/ui'
import { Field, Select, ToggleRow } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { localityLabel, usable, useProviders } from './providers'
import { openProviderEditor } from './ProviderEditor'

/** Request sheet for "Describe photos" and "Suggest tags": provider, payload toggles (LLM-07 defaults), progress. */

type Purpose = 'describe' | 'tags'

const FIELDS: { key: keyof PayloadFields; label: string; hint?: string }[] = [
  { key: 'date', label: 'Capture date', hint: 'Month only, e.g. 2025-05' },
  { key: 'camera', label: 'Camera model' },
  { key: 'tags', label: 'Your tags' },
  { key: 'text', label: 'Title and caption', hint: 'Paths, e-mail addresses and names are masked' },
  { key: 'place', label: 'Place names', hint: 'City, region, country' },
  { key: 'gps', label: 'GPS coordinates' },
  { key: 'people', label: 'Person names' },
  { key: 'filename', label: 'File names', hint: 'Name only, never folders' }
]

function ProviderPicker({ list, value, onChange }: { list: LlmProviderDTO[]; value: number | null; onChange: (id: number) => void }) {
  const p = list.find((x) => x.id === value)
  return (
    <Field
      label="Provider"
      hint={
        p && (
          <span className="inline-flex items-center gap-1">
            {p.locality === 'cloud' ? <Cloud size={11} className="text-warn" /> : <HardDrive size={11} className="text-ok" />}
            {localityLabel(p)}
            {p.locality === 'cloud' ? ' — you’ll confirm exactly what is sent before anything leaves this Mac' : ''}
          </span>
        )
      }
    >
      <Select className="w-full" value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name} · {x.model}
          </option>
        ))}
      </Select>
    </Field>
  )
}

function RunSheet({ purpose, sel, count, onClose }: { purpose: Purpose; sel: SelectionDTO; count: number; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const list = usable(all, defaultId, true)
  // Until the user picks one, follow the best usable provider (the list may still be loading when the sheet opens).
  const [picked, setPicked] = useState<number | null>(list[0]?.id ?? null)
  const providerId = picked ?? list[0]?.id ?? null
  const [fields, setFields] = useState<PayloadFields>(PayloadFieldsSchema.parse({}))
  const [kind, setKind] = useState<'caption' | 'detailed'>('caption')
  const [lang, setLang] = useState('')
  const [max, setMax] = useState(8)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const toast = useApp((s) => s.toast)

  useEffect(
    () =>
      onEvent('llm.progress', (p) => {
        if (p.message !== 'done') setProgress({ done: p.done, total: p.total })
      }),
    []
  )

  const run = async () => {
    if (providerId === null) return
    setProgress({ done: 0, total: Math.min(count, 100) })
    try {
      const r =
        purpose === 'describe'
          ? await rpc('llm.describe', { sel, providerId, kind, fields, lang: lang.trim() || undefined })
          : await rpc('llm.suggestTags', { sel, providerId, fields, max })
      if (r.denied) toast('Nothing was sent', 'info')
      else toast(`${purpose === 'describe' ? 'Descriptions' : 'Tag suggestions'}: ${r.message}`, r.failed ? 'error' : 'success')
      if (r.errors[0]) toast(r.errors[0].error, 'error')
      if (!r.denied) onClose()
    } catch (e) {
      toastError(e, `llm.${purpose}`)
    } finally {
      setProgress(null)
    }
  }

  const title = purpose === 'describe' ? 'Describe Photos with AI' : 'Suggest Tags with AI'
  return (
    <Sheet
      title={title}
      onClose={() => progress === null && onClose()}
      width={520}
      footer={
        progress ? (
          <Button onClick={() => void rpc('llm.cancel', {})}>Stop</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={providerId === null} onClick={() => void run()}>
              <Sparkles size={13} /> {purpose === 'describe' ? 'Describe' : 'Suggest'} {count > 1 ? `${Math.min(count, 100)} Photos` : 'Photo'}
            </Button>
          </>
        )
      }
    >
      {list.length === 0 ? (
        <div className="text-[13px] text-muted">
          No vision-capable AI provider is set up.{' '}
          <button className="text-accent hover:underline" onClick={() => openProviderEditor(null)}>
            Add one…
          </button>
        </div>
      ) : (
        <>
          <ProviderPicker list={list} value={providerId} onChange={setPicked} />
          {purpose === 'describe' ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Style">
                <Tabs
                  value={kind}
                  onChange={setKind}
                  tabs={[
                    { id: 'caption', label: 'Caption' },
                    { id: 'detailed', label: 'Detailed' }
                  ]}
                />
              </Field>
              <Field label="Language">
                <Input className="w-full" value={lang} onChange={(e) => setLang(e.target.value)} placeholder="model default" />
              </Field>
            </div>
          ) : (
            <Field label="At most per photo" hint="Only your existing tags are suggested; nothing is applied until you accept it.">
              <Input
                type="number"
                min={1}
                max={25}
                className="w-24"
                value={max}
                onChange={(e) => setMax(Math.max(1, Math.min(25, Math.floor(Number(e.target.value) || 1))))}
              />
            </Field>
          )}
          <div className="mb-1 mt-1 text-xs font-medium text-muted">Send with each photo (≤ 1024 px JPEG, embedded metadata removed)</div>
          <div className="rounded-md border border-line px-3 py-1">
            {FIELDS.map((f) => (
              <ToggleRow key={f.key} label={f.label} hint={f.hint} checked={fields[f.key]} onChange={(v) => setFields((x) => ({ ...x, [f.key]: v }))} />
            ))}
          </div>
          {count > 100 && <p className="mt-2 text-xs text-warn">Only the first 100 selected photos are processed per run.</p>}
          {progress && (
            <div className="mt-3">
              <div className="mb-1 text-xs text-muted">
                {progress.done} of {progress.total}…
              </div>
              <Progress value={progress.total ? progress.done / progress.total : 0} />
            </div>
          )}
        </>
      )}
    </Sheet>
  )
}

export function openRunSheet(purpose: Purpose, sel: SelectionDTO): void {
  const count = sel.all ? useApp.getState().total - (sel.exclude?.length ?? 0) : sel.include.length
  openSheet((close) => <RunSheet purpose={purpose} sel={sel} count={count} onClose={close} />)
}

function RewriteSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const { list: all, defaultId } = useProviders()
  const list = usable(all, defaultId, false)
  const [providerId, setProviderId] = useState<number | null>(list[0]?.id ?? null)
  const provider = list.find((p) => p.id === providerId)
  const [people, setPeople] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ query: string; explanation: string | null } | null>(null)

  const rewrite = async () => {
    if (providerId === null) return
    setBusy(true)
    try {
      setResult(await rpc('llm.rewriteSearch', { providerId, text, includePeople: people }))
    } catch (e) {
      toastError(e, 'llm.rewriteSearch')
    } finally {
      setBusy(false)
    }
  }
  const apply = () => {
    if (!result?.query.trim()) return
    const st = useApp.getState()
    if (st.nav.view !== 'browse') st.go({ view: 'browse' })
    st.setSearch(result.query.trim())
    onClose()
  }

  return (
    <Sheet
      title="Rewrite Search with AI"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {result ? (
            <Button variant="primary" onClick={apply}>
              Search
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || providerId === null} onClick={() => void rewrite()}>
              <Sparkles size={13} /> {busy ? 'Rewriting…' : 'Rewrite'}
            </Button>
          )}
        </>
      }
    >
      {list.length === 0 ? (
        <div className="text-[13px] text-muted">
          No AI provider is set up.{' '}
          <button className="text-accent hover:underline" onClick={() => openProviderEditor(null)}>
            Add one…
          </button>
        </div>
      ) : (
        <>
          <p className="mb-3 text-[13px]">“{text}”</p>
          <ProviderPicker list={list} value={providerId} onChange={setProviderId} />
          <p className="mb-2 text-xs text-muted">Sent: your search text, today’s date, and the names of your tags and places. No photos, no other metadata.</p>
          <ToggleRow
            label="Include person names"
            hint={provider?.locality === 'cloud' ? 'Lets the model match people, but sends their names to the cloud.' : 'Lets the model match people by name.'}
            checked={people}
            onChange={setPeople}
          />
          {result && (
            <div className="mt-3 rounded-md border border-dashed border-accent/60 p-2">
              <div className="mb-1 flex items-center gap-1 text-[11px] text-muted">
                <Sparkles size={11} className="text-accent" /> Suggested search · {provider?.name} — edit before searching
              </div>
              <Input className="w-full font-mono" value={result.query} onChange={(e) => setResult({ ...result, query: e.target.value })} spellCheck={false} />
              {result.explanation && <p className="mt-1 text-[11px] text-faint">{result.explanation}</p>}
            </div>
          )}
        </>
      )}
    </Sheet>
  )
}

export function openRewriteSheet(text: string): void {
  openSheet((close) => <RewriteSheet text={text} onClose={close} />)
}
