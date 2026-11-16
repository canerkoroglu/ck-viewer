import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { SelectionDTO } from '@shared/types'
import { PayloadFieldsSchema, type PayloadFields } from '@shared/contract/llm'
import { onEvent, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Progress, Sheet, Tabs } from '../../components/ui'
import { Field } from '../fileops/form'
import { openSheet } from '../fileops/host'
import { usable, useProviders } from './providers'
import { openProviderEditor } from './ProviderEditor'
import { PayloadToggles, ProviderPicker } from './payload'

/** Request sheet for "Describe photos" and "Suggest tags": provider, payload toggles (LLM-07 defaults), progress. */

type Purpose = 'describe' | 'tags'

export function NoProvider({ vision }: { vision: boolean }) {
  return (
    <div className="text-[13px] text-muted">
      {vision ? 'No vision-capable AI provider is set up.' : 'No AI provider is set up.'}{' '}
      <button className="text-accent hover:underline" onClick={() => openProviderEditor(null)}>
        Add one…
      </button>
    </div>
  )
}

/** Selection size as shown to the user (a "select all" counts the open query). */
export const selectionSize = (sel: SelectionDTO) => (sel.all ? useApp.getState().total - (sel.exclude?.length ?? 0) : sel.include.length)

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
        <NoProvider vision />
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
          <PayloadToggles title="Send with each photo (≤ 1024 px JPEG, embedded metadata removed)" fields={fields} onChange={setFields} />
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
  openSheet((close) => <RunSheet purpose={purpose} sel={sel} count={selectionSize(sel)} onClose={close} />)
}
