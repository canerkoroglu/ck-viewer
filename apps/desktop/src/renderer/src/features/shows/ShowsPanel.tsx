import { useCallback, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Drama, MapPinned, Mic, PartyPopper, Presentation, Ticket, Trophy, X } from 'lucide-react'
import { EMPTY_EVENT_DETAILS, EVENT_TYPES, dayOfLocal, normCast, type EventDetails, type EventType } from '@shared/event-details'
import { t } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { selectionDto } from '../../stores/app'
import { Button, Input, Section, cx } from '../../components/ui'
import { SidebarAction, SidebarItem, SidebarSection } from '../../components/Sidebar'
import type { InspectorProps } from '../types'
import { run } from '../organize/data'
import { fmtEventDate, useShows, useSuggestions, type SuggestField } from './data'

/** Inspector "Event" panel (single and multi-selection) and the sidebar "Shows" section. */

export function EventTypeIcon({ type, size = 14 }: { type: EventType | null; size?: number }) {
  switch (type) {
    case 'concert':
      return <Mic size={size} />
    case 'theatre':
      return <Drama size={size} />
    case 'festival':
      return <PartyPopper size={size} />
    case 'sport':
      return <Trophy size={size} />
    case 'conference':
      return <Presentation size={size} />
    default:
      return <Ticket size={size} />
  }
}

type TextKey = 'name' | 'venue' | 'city' | 'country'

/** Text input with autocomplete from the values already in the catalog. */
function SuggestInput({
  field,
  value,
  placeholder,
  onChange,
  onCommit
}: {
  field: SuggestField
  value: string
  placeholder?: string
  onChange: (v: string) => void
  onCommit?: () => void
}) {
  const list = useId()
  const [focused, setFocused] = useState(false)
  const items = useSuggestions(field, value, focused)
  return (
    <>
      <Input
        value={value}
        list={list}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => {
          setFocused(false)
          onCommit?.()
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="min-w-0 flex-1"
      />
      <datalist id={list}>
        {items.map((s) => (
          <option key={s} value={s} aria-label={s} />
        ))}
      </datalist>
    </>
  )
}

/** Performers as removable chips plus an input (Enter or comma adds; Backspace on an empty input removes the last). */
function CastInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const list = useId()
  const [draft, setDraft] = useState('')
  const [focused, setFocused] = useState(false)
  const items = useSuggestions('cast', draft, focused)
  const add = () => {
    const next = normCast([...value, ...draft.split(',')])
    setDraft('')
    if (next.length !== value.length) onChange(next)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      add()
    } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
  }
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 rounded-md border border-line bg-bg px-1 py-0.5 focus-within:border-accent">
      {value.map((n) => (
        <span key={n} className="flex h-5 items-center gap-0.5 rounded-full bg-elev pl-2 pr-0.5 text-[12px]">
          {n}
          <button
            aria-label={t('shows.panel.removeCast', { name: n })}
            className="text-faint hover:text-fg"
            onClick={() => onChange(value.filter((x) => x !== n))}
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        value={draft}
        list={list}
        placeholder={value.length ? undefined : t('shows.panel.castPlaceholder')}
        onFocus={() => setFocused(true)}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => {
          setFocused(false)
          if (draft.trim()) add()
        }}
        className="h-6 min-w-[6rem] flex-1 bg-transparent px-1 text-[13px] text-fg outline-none placeholder:text-faint"
      />
      <datalist id={list}>
        {items.map((s) => (
          <option key={s} value={s} aria-label={s} />
        ))}
      </datalist>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-1.5 flex items-center gap-2">
      <span className="w-16 shrink-0 text-muted">{label}</span>
      {children}
    </label>
  )
}

interface Form {
  type: EventType | null
  name: string
  cast: string[]
  date: string
  venue: string
  city: string
  country: string
}

const formOf = (d: EventDetails, date: string): Form => ({
  type: d.type,
  name: d.name ?? '',
  cast: d.cast,
  date: d.date ?? date,
  venue: d.venue ?? '',
  city: d.city ?? '',
  country: d.country ?? ''
})

/** Stored details of the focused photo, refreshed when it changes. */
function useStored(id: number | null): EventDetails | null | undefined {
  const [stored, setStored] = useState<{ id: number | null; d: EventDetails | null } | null>(null)
  const load = useCallback(() => {
    if (id !== null)
      void rpc('shows.get', { id })
        .then((d) => setStored({ id, d }))
        .catch(logged('shows.get'))
  }, [id])
  useEffect(() => {
    load()
    return onEvent('photo.changed', (p) => id !== null && p.ids.includes(id) && load())
  }, [load, id])
  return stored && stored.id === id ? stored.d : undefined
}

/**
 * Event details (type, name, cast, date, venue, city, country). One photo: shows and saves its values on blur (the date
 * defaults to the capture date). Several photos: starts empty and "Apply" sets only the filled-in fields, one undo step.
 */
export function EventPanel({ detail, count }: InspectorProps) {
  const multi = count > 1
  const stored = useStored(detail?.id ?? null)
  const capture = detail?.taken !== null && detail?.taken !== undefined ? dayOfLocal(detail.taken) : ''
  const source = multi ? formOf(EMPTY_EVENT_DETAILS, '') : formOf(stored ?? EMPTY_EVENT_DETAILS, capture)
  const sourceKey = `${detail?.id}:${multi}:${JSON.stringify(source)}`
  const [synced, setSynced] = useState(sourceKey)
  const [form, setForm] = useState(source)
  // Another photo, selection mode or stored value: drop local edits and show the stored details.
  if (synced !== sourceKey) {
    setSynced(sourceKey)
    setForm(source)
  }
  if (!detail || (!multi && stored === undefined)) return null

  /** Single photo: save the fields that differ from what is stored. */
  const save = (f: Form) => {
    if (multi) return
    const patch: Record<string, unknown> = {}
    for (const k of ['type', 'name', 'venue', 'city', 'country'] as const) if ((f[k] || null) !== (source[k] || null)) patch[k] = f[k] || null
    if (JSON.stringify(f.cast) !== JSON.stringify(source.cast)) patch.cast = f.cast
    if (f.date !== source.date) patch.date = f.date || null
    if (!Object.keys(patch).length) return
    // Until a date is saved the capture date is shown; it is stored with the first other field.
    void run(() => rpc('shows.set', { sel: { include: [detail.id] }, ...patch, fillDate: patch.date === undefined }))
  }
  const set = (patch: Partial<Form>, commit = false) => {
    const next = { ...form, ...patch }
    setForm(next)
    if (commit) save(next)
  }
  const applyMulti = () => {
    const sel = selectionDto()
    if (!sel) return
    const patch: Record<string, unknown> = {}
    if (form.type) patch.type = form.type
    for (const k of ['name', 'venue', 'city', 'country'] as const) if (form[k].trim()) patch[k] = form[k]
    if (form.cast.length) patch.cast = form.cast
    if (form.date) patch.date = form.date
    if (!Object.keys(patch).length) return
    void run(() => rpc('shows.set', { sel, ...patch, fillDate: !form.date })).then((r) => r && setForm(formOf(EMPTY_EVENT_DETAILS, '')))
  }
  const place = detail.location
  const usePlace = () => set({ city: place?.city ?? form.city, country: place?.countryCode ?? form.country }, true)
  const text = (k: TextKey, field: SuggestField, placeholder?: string) => (
    <SuggestInput field={field} value={form[k]} placeholder={placeholder} onChange={(v) => set({ [k]: v })} onCommit={() => save(form)} />
  )
  return (
    <Section title={multi ? t('inspector.selected', { title: t('shows.panel.title'), count }) : t('shows.panel.title')}>
      <Field label={t('shows.panel.type')}>
        <select
          value={form.type ?? ''}
          onChange={(e) => set({ type: (EVENT_TYPES as readonly string[]).includes(e.target.value) ? (e.target.value as EventType) : null }, true)}
          className="h-7 min-w-0 flex-1 rounded-md border border-line bg-bg px-1 text-[13px]"
        >
          <option value="">{t('shows.panel.noType')}</option>
          {EVENT_TYPES.map((v) => (
            <option key={v} value={v}>
              {t(`shows.type.${v}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('shows.panel.name')}>{text('name', 'name', t('shows.panel.namePlaceholder'))}</Field>
      <Field label={t('shows.panel.cast')}>
        <CastInput value={form.cast} onChange={(cast) => set({ cast }, true)} />
      </Field>
      <Field label={t('shows.panel.date')}>
        <Input
          type="date"
          value={form.date}
          title={!multi && !stored?.date && form.date === capture ? t('shows.panel.dateFromCapture') : undefined}
          onChange={(e) => set({ date: e.target.value })}
          onBlur={() => save(form)}
          className={cx('min-w-0 flex-1', !multi && !stored?.date && form.date === capture && 'text-muted')}
        />
      </Field>
      <Field label={t('shows.panel.venue')}>{text('venue', 'venue', t('shows.panel.venuePlaceholder'))}</Field>
      <Field label={t('shows.panel.city')}>{text('city', 'city', t('shows.panel.cityPlaceholder'))}</Field>
      <Field label={t('shows.panel.country')}>{text('country', 'country', t('shows.panel.countryPlaceholder'))}</Field>
      <div className="mt-1 flex flex-wrap gap-1">
        {multi && (
          <Button size="sm" variant="primary" onClick={applyMulti}>
            {t('shows.panel.apply', { count })}
          </Button>
        )}
        {place?.city && (
          <Button size="sm" title={t('shows.panel.usePlaceHint', { place: [place.city, place.country].filter(Boolean).join(', ') })} onClick={usePlace}>
            <MapPinned size={12} />
            {t('shows.panel.usePlace')}
          </Button>
        )}
        {!multi && stored && detail.eventId !== null && detail.eventTitle && (
          <Button size="sm" title={t('shows.panel.applyToEventHint')} onClick={() => void run(() => rpc('shows.applyToEvent', { photoId: detail.id }))}>
            {t('shows.panel.applyToEvent', { event: detail.eventTitle })}
          </Button>
        )}
      </div>
      {multi && <div className="mt-1 text-[11px] text-faint">{t('shows.panel.multiHint')}</div>}
    </Section>
  )
}

const FIRST = 8

/** Sidebar "Shows": photos grouped by event name + date + venue, newest first. */
export function ShowsSection() {
  const data = useShows(500)
  const [all, setAll] = useState(false)
  if (!data?.total) return null
  const items = all ? data.items : data.items.slice(0, FIRST)
  return (
    <SidebarSection title={t('shows.section')}>
      {items.map((g) => (
        <SidebarItem
          key={`${g.name}\u0000${g.date}\u0000${g.venue}`}
          icon={<EventTypeIcon type={g.type} />}
          tint="pink"
          label={g.date ? t('shows.item', { name: g.name, date: fmtEventDate(g.date) }) : g.name}
          count={g.count}
          source={{ kind: 'show', name: g.name, date: g.date, venue: g.venue }}
        />
      ))}
      {data.items.length > FIRST && (
        <SidebarAction
          icon={<Ticket size={13} />}
          label={all ? t('shows.showFewer') : t('shows.showAll', { count: data.total })}
          onClick={() => setAll(!all)}
        />
      )}
    </SidebarSection>
  )
}
