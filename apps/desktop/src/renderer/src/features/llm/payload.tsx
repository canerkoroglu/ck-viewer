import { Cloud, HardDrive } from 'lucide-react'
import type { LlmProviderDTO, PayloadFields } from '@shared/contract/llm'
import { Field, Select, ToggleRow } from '../fileops/form'
import { localityLabel } from './providers'

/** Shared request-sheet controls: provider picker and the per-request payload toggles (LLM-07 defaults). */

export const FIELDS: { key: keyof PayloadFields; label: string; hint?: string }[] = [
  { key: 'date', label: 'Capture date', hint: 'Month only, e.g. 2025-05' },
  { key: 'camera', label: 'Camera model' },
  { key: 'tags', label: 'Your tags' },
  { key: 'text', label: 'Title and caption', hint: 'Paths, e-mail addresses and names are masked' },
  { key: 'place', label: 'Place names', hint: 'City, region, country' },
  { key: 'gps', label: 'GPS coordinates' },
  { key: 'people', label: 'Person names' },
  { key: 'filename', label: 'File names', hint: 'Name only, never folders' }
]

export function ProviderPicker({ list, value, onChange }: { list: LlmProviderDTO[]; value: number | null; onChange: (id: number) => void }) {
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

export function PayloadToggles({ title, fields, onChange }: { title: string; fields: PayloadFields; onChange: (f: PayloadFields) => void }) {
  return (
    <>
      <div className="mb-1 mt-1 text-xs font-medium text-muted">{title}</div>
      <div className="rounded-md border border-line px-3 py-1">
        {FIELDS.map((f) => (
          <ToggleRow key={f.key} label={f.label} hint={f.hint} checked={fields[f.key]} onChange={(v) => onChange({ ...fields, [f.key]: v })} />
        ))}
      </div>
    </>
  )
}
