import type { ReactNode } from 'react'
import type { AlbumDTO, TagDTO } from '@shared/contract/tags'
import type { RuleLeaf, RuleValue } from '@shared/query'
import { VOCAB } from '@shared/ai-vocab'
import { t, tRich } from '@shared/i18n'
import { Input, Stars } from '../../components/ui'
import { AlbumPicker, FolderPicker, TagPicker } from './RulePickers'
import { MB, aiLabelValue, dayOf, fieldDef, msOfDay, valueList } from './rules'

/** Value input of one smart-album rule, chosen by the field kind and comparison. */

/** Muted connective text between inputs (`<faint>and</faint>`); `key` keeps rich-text parts distinct. */
const faint = (key: string) => (chunks: ReactNode[]) => (
  <span key={key} className="text-faint">
    {chunks}
  </span>
)

function NumberInput({ value, onChange, scale = 1, step }: { value: number; onChange: (n: number) => void; scale?: number; step?: number }) {
  return (
    <Input
      type="number"
      step={step ?? 'any'}
      value={Number.isFinite(value) ? +(value / scale).toFixed(4) : ''}
      onChange={(e) => onChange(Number(e.target.value) * scale)}
      className="w-24"
    />
  )
}

export function ValueEditor({ leaf, onChange, tags, albums }: { leaf: RuleLeaf; onChange: (v: RuleValue) => void; tags: TagDTO[]; albums: AlbumDTO[] }) {
  const def = fieldDef(leaf.field)
  if (!def || leaf.cmp === 'is_null' || leaf.cmp === 'not_null') return <div className="flex-1" />
  const v = leaf.value
  const pair = Array.isArray(v) ? v.map(Number) : [Number(v), Number(v)]
  if (leaf.cmp === 'between' && def.kind !== 'date') {
    const scale = def.kind === 'size' ? MB : 1
    return (
      <div className="flex flex-1 items-center gap-1">
        {tRich<ReactNode>('organize.rules.between', {
          from: <NumberInput key="from" value={pair[0]} scale={scale} onChange={(n) => onChange([n, pair[1]])} />,
          to: <NumberInput key="to" value={pair[1]} scale={scale} onChange={(n) => onChange([pair[0], n])} />,
          faint: faint('and')
        })}
        {def.unit && <span className="text-faint">{t(def.unit)}</span>}
      </div>
    )
  }
  switch (def.kind) {
    case 'stars':
      return (
        <div className="flex flex-1 items-center">
          <Stars value={Number(v)} onChange={(n) => onChange(n)} />
        </div>
      )
    case 'bool':
      return (
        <select
          value={v === false ? 'no' : 'yes'}
          onChange={(e) => onChange(e.target.value === 'yes')}
          className="h-7 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          <option value="yes">{t('organize.rules.yes')}</option>
          <option value="no">{t('organize.rules.no')}</option>
        </select>
      )
    case 'enum':
      return (
        <select
          value={v === null ? 'none' : String(v)}
          onChange={(e) => onChange(e.target.value)}
          className="h-7 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          {def.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {t(o.label)}
            </option>
          ))}
        </select>
      )
    case 'date':
      if (leaf.cmp === 'year') return <NumberInput value={Number(v)} step={1} onChange={(n) => onChange(Math.round(n))} />
      if (leaf.cmp === 'month')
        return <Input type="month" value={String(v).replace(/^(\d{4})-(\d)$/, '$1-0$2')} onChange={(e) => onChange(e.target.value)} className="w-40" />
      if (leaf.cmp === 'day') return <Input type="date" value={String(v)} onChange={(e) => onChange(e.target.value)} className="w-40" />
      if (leaf.cmp === 'within_days')
        return (
          <div className="flex flex-1 items-center gap-1">
            <NumberInput value={Number(v)} step={1} onChange={(n) => onChange(Math.max(1, Math.round(n)))} />
            <span className="text-faint">{t('organize.rules.days')}</span>
          </div>
        )
      return (
        <div className="flex flex-1 items-center gap-1">
          {tRich<ReactNode>('organize.rules.between', {
            from: (
              <Input
                key="from"
                type="date"
                value={dayOf(pair[0])}
                onChange={(e) => e.target.value && onChange([msOfDay(e.target.value), pair[1]])}
                className="w-36"
              />
            ),
            to: (
              <Input
                key="to"
                type="date"
                value={dayOf(pair[1])}
                onChange={(e) => e.target.value && onChange([pair[0], msOfDay(e.target.value, true)])}
                className="w-36"
              />
            ),
            faint: faint('and')
          })}
        </div>
      )
    case 'tag':
      return <TagPicker value={valueList(v)} onChange={onChange} tags={tags} />
    case 'album':
      return <AlbumPicker value={Array.isArray(v) ? v : []} onChange={onChange} albums={albums} />
    case 'folder':
      return <FolderPicker value={Number(v)} onChange={onChange} />
    case 'size':
      return (
        <div className="flex flex-1 items-center gap-1">
          <NumberInput value={Number(v)} scale={MB} onChange={onChange} />
          <span className="text-faint">{t('organize.rules.unit.mb')}</span>
        </div>
      )
    case 'number':
      return (
        <div className="flex flex-1 items-center gap-1">
          <NumberInput value={Number(v)} onChange={onChange} />
          {def.unit && <span className="text-faint">{t(def.unit)}</span>}
        </div>
      )
    case 'text':
      return <Input value={v === null ? '' : String(v)} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1" />
    case 'ai_label': {
      // Label from the on-device vocabulary + minimum calibrated score (stored labels start at 50 %).
      const [label, min] = aiLabelValue(v)
      return (
        <div className="flex flex-1 items-center gap-1">
          <Input list="ck-ai-labels" value={label} onChange={(e) => onChange([e.target.value, min])} className="min-w-0 flex-1" />
          <datalist id="ck-ai-labels">
            {VOCAB.map((x) => (
              <option key={x.label} value={x.label} aria-label={x.label} />
            ))}
          </datalist>
          {tRich<ReactNode>('organize.rules.scoreMin', {
            input: <NumberInput key="min" value={min} scale={0.01} step={5} onChange={(n) => onChange([label, Math.min(1, Math.max(0, n))])} />,
            label: faint('label'),
            unit: faint('unit')
          })}
        </div>
      )
    }
  }
}
