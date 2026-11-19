import { Cloud, HardDrive } from 'lucide-react'
import type { LlmProviderDTO, PayloadFields } from '@shared/contract/llm'
import { Field, Select, ToggleRow } from '../fileops/form'
import { t, type MessageKey } from '@shared/i18n'
import { localityLabel } from './providers'

/** Shared request-sheet controls: provider picker and the per-request payload toggles (LLM-07 defaults). */

export const FIELDS: { key: keyof PayloadFields; label: MessageKey; hint?: MessageKey }[] = [
  { key: 'date', label: 'llm.payload.date', hint: 'llm.payload.dateHint' },
  { key: 'camera', label: 'llm.payload.camera' },
  { key: 'tags', label: 'llm.payload.tags' },
  { key: 'text', label: 'llm.payload.text', hint: 'llm.payload.textHint' },
  { key: 'place', label: 'llm.payload.place', hint: 'llm.payload.placeHint' },
  { key: 'gps', label: 'llm.payload.gps' },
  { key: 'people', label: 'llm.payload.people' },
  { key: 'filename', label: 'llm.payload.filename', hint: 'llm.payload.filenameHint' }
]

export function ProviderPicker({ list, value, onChange }: { list: LlmProviderDTO[]; value: number | null; onChange: (id: number) => void }) {
  const p = list.find((x) => x.id === value)
  return (
    <Field
      label={t('llm.payload.provider')}
      hint={
        p && (
          <span className="inline-flex items-center gap-1">
            {p.locality === 'cloud' ? <Cloud size={11} className="text-warn" /> : <HardDrive size={11} className="text-ok" />}
            {localityLabel(p)}
            {p.locality === 'cloud' ? t('llm.payload.cloudConfirm') : ''}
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

export function PayloadToggles({ title, fields, onChange }: { title: string; fields: PayloadFields; onChange: (f: PayloadFields) => void }) {
  return (
    <>
      <div className="mb-1 mt-1 text-xs font-medium text-muted">{title}</div>
      <div className="rounded-md border border-line px-3 py-1">
        {FIELDS.map((f) => (
          <ToggleRow key={f.key} label={t(f.label)} hint={f.hint && t(f.hint)} checked={fields[f.key]} onChange={(v) => onChange({ ...fields, [f.key]: v })} />
        ))}
      </div>
    </>
  )
}
