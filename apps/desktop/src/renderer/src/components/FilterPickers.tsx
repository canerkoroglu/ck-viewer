import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { RuleLeaf } from '@shared/query'
import { t } from '@shared/i18n'
import { rpc } from '../lib/rpc'
import { logged } from '../lib/report'
import { fmtCount } from '../lib/format'
import { cameraOf } from '../features/viewer/listColumns'
import { Input, cx } from './ui'

/** Filter-bar pickers (BRW-10): date range, camera, tag, person and place, each compiled through existing rule fields. */

export interface PickOption {
  key: string
  label: string
  hint?: string
  count?: number
  /** Leaves this option puts in the filter bar (replacing the picker's fields). */
  leaves: RuleLeaf[]
}

/** Chip that opens a dropdown below it; closes on outside pointer-down and Escape. */
function Popover({ label, active, children }: { label: ReactNode; active: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Node && wrap.current?.contains(e.target))) setOpen(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [open])
  return (
    <div
      ref={wrap}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        className={cx(
          'flex h-6 max-w-[220px] items-center gap-1 rounded-md px-2 text-xs',
          active || open ? 'bg-accent/30 text-fg' : 'text-muted hover:bg-elev hover:text-fg'
        )}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="truncate">{label}</span>
        <ChevronDown size={11} className="shrink-0 opacity-70" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-64 rounded-lg border border-line bg-panel p-1.5 text-[12px] shadow-lg">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

/** Searchable option list; the active option's label is resolved by loading the options once. */
export function ListPicker({
  title,
  activeKey,
  fallback,
  load,
  onPick,
  empty
}: {
  title: string
  /** Key of the option the current filter corresponds to (null = not filtering on this). */
  activeKey: string | null
  /** Shown while the active option's label is unknown. */
  fallback: string | null
  load: () => Promise<PickOption[]>
  onPick: (o: PickOption | null) => void
  empty: string
}) {
  const [options, setOptions] = useState<PickOption[] | null>(null)
  const [text, setText] = useState('')
  const [hi, setHi] = useState(0)
  const loadOptions = () =>
    void load()
      .then(setOptions)
      .catch(logged(`filter.${title}`))
  // Resolve the label of a restored / externally set filter (only when it appears without loaded options).
  const resolveActive = useEffectEvent(() => {
    if (!options) loadOptions()
  })
  useEffect(() => {
    if (activeKey !== null) resolveActive()
  }, [activeKey])
  const active = activeKey === null ? null : (options?.find((o) => o.key === activeKey) ?? null)
  const label = activeKey === null ? title : t('shell.picker.label', { title, value: active?.label ?? fallback ?? '…' })
  const q = text.trim().toLowerCase()
  const shown = (options ?? []).filter((o) => !q || o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q)).slice(0, 200)
  return (
    <Popover label={label} active={activeKey !== null}>
      {(close) => {
        const pick = (o: PickOption | null) => {
          onPick(o)
          close()
        }
        const onKey = (e: KeyboardEvent) => {
          if (e.key === 'ArrowDown') setHi((h) => Math.min(shown.length - 1, h + 1))
          else if (e.key === 'ArrowUp') setHi((h) => Math.max(0, h - 1))
          else if (e.key === 'Enter' && shown[hi]) pick(shown[hi])
          else return
          e.preventDefault()
        }
        return (
          <>
            <Input
              autoFocus
              className="mb-1 w-full"
              placeholder={t('shell.picker.find', { what: title.toLowerCase() })}
              value={text}
              onFocus={() => !options && loadOptions()}
              onChange={(e) => {
                setText(e.target.value)
                setHi(0)
              }}
              onKeyDown={onKey}
            />
            <div className="max-h-64 overflow-y-auto" role="listbox" aria-label={title}>
              {activeKey !== null && (
                <button className="flex h-6 w-full items-center rounded px-2 text-left text-accent hover:bg-elev" onClick={() => pick(null)}>
                  {t('shell.picker.any', { what: title.toLowerCase() })}
                </button>
              )}
              {shown.map((o, i) => (
                <button
                  key={o.key}
                  role="option"
                  aria-selected={o.key === activeKey}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => pick(o)}
                  className={cx('flex h-6 w-full items-center gap-2 rounded px-2 text-left', i === hi && 'bg-elev', o.key === activeKey && 'text-accent')}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {o.label}
                    {o.hint && <span className="ml-1.5 text-faint">{o.hint}</span>}
                  </span>
                  {o.count !== undefined && <span className="shrink-0 text-[11px] text-faint tabular">{fmtCount(o.count)}</span>}
                </button>
              ))}
              {options && !shown.length && <div className="px-2 py-1 text-faint">{q ? t('shell.picker.noMatch') : empty}</div>}
              {!options && <div className="px-2 py-1 text-faint">{t('common.loading')}</div>}
            </div>
          </>
        )
      }}
    </Popover>
  )
}

// Date range ------------------------------------------------------------------------------------

const DAY = 86400000

/** `yyyy-mm-dd` (date input) → "local as UTC" ms at the start of that day (the `taken_local` convention). */
export function dayStart(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null
}
const dayInput = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Date-taken leaf for an inclusive day range (either end open); null when both ends are empty. */
export function takenRange(from: string, to: string): RuleLeaf | null {
  const a = dayStart(from)
  const b = dayStart(to)
  if (a !== null && b !== null) return { field: 'taken', cmp: 'between', value: [Math.min(a, b), Math.max(a, b) + DAY - 1] }
  if (a !== null) return { field: 'taken', cmp: '>=', value: a }
  if (b !== null) return { field: 'taken', cmp: '<=', value: b + DAY - 1 }
  return null
}

/** Inverse of takenRange for the inputs (other `taken` comparisons show as empty). */
export function rangeOf(l: RuleLeaf | undefined): { from: string; to: string } {
  if (!l) return { from: '', to: '' }
  if (l.cmp === 'between' && Array.isArray(l.value)) return { from: dayInput(Number(l.value[0])), to: dayInput(Number(l.value[1])) }
  if (l.cmp === '>=' && typeof l.value === 'number') return { from: dayInput(l.value), to: '' }
  if (l.cmp === '<=' && typeof l.value === 'number') return { from: '', to: dayInput(l.value) }
  return { from: '', to: '' }
}

export function DateRangePicker({ leaf, onChange }: { leaf: RuleLeaf | undefined; onChange: (l: RuleLeaf | null) => void }) {
  const { from, to } = rangeOf(leaf)
  const label = !leaf
    ? t('shell.picker.date')
    : from && to
      ? t('shell.picker.range', { from, to })
      : from
        ? t('shell.picker.fromDate', { date: from })
        : to
          ? t('shell.picker.untilDate', { date: to })
          : t('shell.picker.date')
  return (
    <Popover label={label} active={!!leaf}>
      {(close) => (
        <div className="flex flex-col gap-1.5 p-1">
          <label className="flex items-center gap-2">
            <span className="w-10 text-muted">{t('shell.picker.from')}</span>
            <Input type="date" className="flex-1" value={from} onChange={(e) => onChange(takenRange(e.target.value, to))} />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-10 text-muted">{t('shell.picker.to')}</span>
            <Input type="date" className="flex-1" value={to} onChange={(e) => onChange(takenRange(from, e.target.value))} />
          </label>
          {leaf && (
            <button
              className="self-start text-accent hover:underline"
              onClick={() => {
                onChange(null)
                close()
              }}
            >
              {t('shell.picker.anyDate')}
            </button>
          )}
        </div>
      )}
    </Popover>
  )
}

// Option sources --------------------------------------------------------------------------------

export async function cameraOptions(): Promise<PickOption[]> {
  const rows = await rpc('library.cameras', {})
  return rows.map((r): PickOption => ({
    key: `cam:${r.camera.toLowerCase()}`,
    label: cameraOf(r) ?? r.camera,
    count: r.count,
    leaves: [{ field: 'camera', cmp: '=', value: r.camera }]
  }))
}

export async function tagOptions(): Promise<PickOption[]> {
  const tags = await rpc('tags.list', {})
  return tags
    .filter((tag) => tag.kind !== 'category' || tag.count > 0)
    .map((tag): PickOption => {
      const parts = tag.path.split('|')
      return {
        key: `tag:${tag.id}`,
        label: tag.name,
        hint: parts.length > 1 ? parts.slice(0, -1).join(' › ') : undefined,
        count: tag.count,
        leaves: [{ field: 'tag', cmp: 'has', value: [tag.id] }]
      }
    })
}

export async function personOptions(): Promise<PickOption[]> {
  const people = await rpc('people.list', {})
  return people.map((p): PickOption => ({
    key: `person:${p.id}`,
    label: p.name,
    count: p.photoCount,
    leaves: [{ field: 'person', cmp: 'has', value: [p.id] }]
  }))
}

export async function placeOptions(): Promise<PickOption[]> {
  const countries = await rpc('geo.places', {})
  const out: PickOption[] = []
  for (const c of countries) {
    out.push({ key: `cc:${c.cc}`, label: c.name, count: c.count, leaves: [{ field: 'country', cmp: '=', value: c.cc }] })
    for (const r of c.regions)
      for (const ci of r.cities)
        out.push({
          key: `city:${c.cc}:${r.admin1 ?? ''}:${ci.city}`,
          label: ci.city,
          hint: [r.admin1, c.name].filter(Boolean).join(', '),
          count: ci.count,
          // Same-named cities in different regions are separate entries: the region narrows the filter too.
          leaves: [
            { field: 'country', cmp: '=', value: c.cc },
            ...(r.admin1 !== null ? [{ field: 'admin1', cmp: '=', value: r.admin1 } as const] : []),
            { field: 'city', cmp: '=', value: ci.city }
          ]
        })
  }
  return out
}
