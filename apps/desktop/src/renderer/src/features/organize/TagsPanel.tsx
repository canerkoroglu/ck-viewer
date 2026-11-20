import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { SelectionTagDTO, SuggestionDTO, TagDTO } from '@shared/contract/tags'
import { getLocale, t as tr } from '@shared/i18n'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'
import type { InspectorProps } from '../types'
import { HEADING, Section, cx } from '../../components/ui'
import { useSettings } from '../settings/useSettings'
import { prettyPath, pushRecentTags, recentTags, run, useQuickSlots, useTags } from './data'

/** Inspector "Tags" panel (UI_UX §4.10 #3): chips, autocomplete input (T), AI suggestions review. */

export const FOCUS_TAGS_EVENT = 'ck:focus-tags'

interface Chip {
  id: number
  path: string
  name: string
  color: string | null
  count: number
}

interface SuggestionGroup {
  tagId: number
  path: string
  name: string
  confidence: number | null
  source: string
  modelId: string | null
  modelVersion: string | null
  createdAt: number
  photos: number
}

function groupSuggestions(rows: SuggestionDTO[]): SuggestionGroup[] {
  const m = new Map<number, SuggestionGroup>()
  for (const r of rows) {
    const g = m.get(r.tagId)
    if (g) {
      g.photos++
      g.confidence = Math.max(g.confidence ?? 0, r.confidence ?? 0)
    } else m.set(r.tagId, { ...r, photos: 1 })
  }
  return [...m.values()].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
}

/** Chips and suggestion groups of a single photo, straight from its detail. */
function fromDetail(detail: NonNullable<InspectorProps['detail']>): { chips: Chip[]; suggestions: SuggestionGroup[] } {
  return {
    chips: detail.tags.filter((t) => t.status === 'accepted').map((t) => ({ id: t.id, path: t.path, name: t.name, color: null, count: 1 })),
    suggestions: detail.tags
      .filter((t) => t.status === 'suggested')
      .map((t) => ({ ...t, tagId: t.id, photos: 1 }))
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
  }
}

/** Suggestion tooltip with its provenance (AI-08): origin, model id + version, confidence, when. */
function provenance(s: SuggestionGroup, multi: boolean): string {
  const origin = s.source === 'ai_cloud' ? tr('organize.panel.originCloud') : tr('organize.panel.originDevice')
  const model = s.modelId ? (s.modelVersion ? tr('organize.panel.model', { id: s.modelId, version: s.modelVersion }) : s.modelId) : null
  const conf = s.confidence === null ? tr('organize.panel.noConfidence') : tr('organize.panel.confidence', { value: Math.round(s.confidence * 100) / 100 })
  const parts = [
    prettyPath(s.path),
    origin,
    model,
    conf,
    new Date(s.createdAt).toLocaleString(getLocale()),
    multi ? tr('common.photos', { count: s.photos }) : null
  ]
  return parts.filter((p) => p !== null).join(' · ')
}

function TagInput({ onApply }: { onApply: (t: { tagId?: number; path?: string }) => void }) {
  const [q, setQ] = useState('')
  const [sugs, setSugs] = useState<TagDTO[]>([])
  const [hi, setHi] = useState(0)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const focus = () => {
      useApp.getState().set('inspector', true)
      setTimeout(() => ref.current?.focus(), 0)
    }
    window.addEventListener(FOCUS_TAGS_EVENT, focus)
    return () => window.removeEventListener(FOCUS_TAGS_EVENT, focus)
  }, [])
  useEffect(() => {
    if (!q.trim()) return
    let alive = true
    void rpc('tags.search', { text: q, limit: 8 })
      .then((r) => {
        if (!alive) return
        setSugs(r)
        setHi(0)
      })
      .catch(logged('organize.tagInput.search'))
    return () => {
      alive = false
    }
  }, [q])
  const changeQ = (v: string) => {
    setQ(v)
    if (!v.trim()) setSugs([])
  }
  const submit = (t?: TagDTO) => {
    const text = q.trim()
    if (t) onApply({ tagId: t.id })
    else if (text) onApply({ path: text })
    setQ('')
    setSugs([])
  }
  const exact = sugs.find(
    (s) =>
      s.path.toLowerCase() ===
        q
          .trim()
          .toLowerCase()
          .replace(/\s*[>/]\s*/g, '|') || s.name.toLowerCase() === q.trim().toLowerCase()
  )
  return (
    <div className="relative mt-2">
      <input
        ref={ref}
        value={q}
        placeholder={tr('organize.panel.inputPlaceholder')}
        aria-label={tr('organize.panel.inputAria')}
        onChange={(e) => changeQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && sugs.length) {
            e.preventDefault()
            setHi((hi + 1) % sugs.length)
          } else if (e.key === 'ArrowUp' && sugs.length) {
            e.preventDefault()
            setHi((hi - 1 + sugs.length) % sugs.length)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            // Exact match wins; a typed hierarchy creates the path; otherwise the highlighted suggestion.
            submit(exact ?? (/[|>]/.test(q) ? undefined : sugs[hi]))
          } else if (e.key === 'Escape') {
            changeQ('')
            ref.current?.blur()
          }
        }}
        className="h-7 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg outline-none placeholder:text-faint focus:border-accent"
      />
      {sugs.length > 0 && (
        <div className="absolute left-0 right-0 top-8 z-20 overflow-hidden rounded-md border border-line bg-panel shadow-xl" role="listbox">
          {sugs.map((s, i) => (
            <button
              key={s.id}
              role="option"
              aria-selected={i === hi}
              onMouseDown={(e) => {
                e.preventDefault()
                submit(s)
              }}
              className={cx('flex w-full items-center gap-2 px-2 py-1 text-left text-[13px]', i === hi ? 'bg-accent/30' : 'hover:bg-elev')}
            >
              <span className="flex-1 truncate">{prettyPath(s.path)}</span>
              <span className="text-[11px] text-faint">{s.count}</span>
            </button>
          ))}
          {!exact && q.trim() && (
            <button
              onMouseDown={(e) => {
                e.preventDefault()
                onApply({ path: q.trim() })
                setQ('')
                setSugs([])
              }}
              className="block w-full px-2 py-1 text-left text-[12px] text-accent hover:bg-elev"
            >
              {tr('organize.panel.createTag', { name: q.trim() })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function TagsPanel({ detail, count, refresh }: InspectorProps) {
  const [multiChips, setMultiChips] = useState<Chip[]>([])
  const [multiSuggestions, setMultiSuggestions] = useState<SuggestionGroup[]>([])
  const { data: slots } = useQuickSlots()
  const { data: allTags } = useTags()
  const acceptMin = useSettings()?.['tags.acceptAllMin'] ?? 0.8
  const multi = count > 1
  // One photo: chips and suggestions come with the detail; several: loaded for the selection and kept live.
  const single = useMemo(() => (!multi && detail ? fromDetail(detail) : null), [multi, detail])
  const loadMulti = useCallback(() => {
    const sel = selectionDto()
    if (!sel) return
    void rpc('tags.forSelection', { sel })
      .then((r: SelectionTagDTO[]) => setMultiChips(r))
      .catch(logged('organize.tagsPanel.chips'))
    void rpc('tags.suggestions', { sel })
      .then((r) => setMultiSuggestions(groupSuggestions(r)))
      .catch(logged('organize.tagsPanel.suggestions'))
  }, [])
  useEffect(() => {
    // `detail` follows the focus: a changed multi-selection reloads with it.
    if (!multi || !detail) return
    loadMulti()
    const offs = [onEvent('tags.changed', loadMulti), onEvent('photo.changed', loadMulti)]
    return () => offs.forEach((o) => o())
  }, [loadMulti, multi, detail])
  if (!detail) return null
  const chips = single ? single.chips : multiChips
  const suggestions = single ? single.suggestions : multiSuggestions
  const colors = new Map(allTags.map((t) => [t.id, t.color]))
  const after = () => (multi ? loadMulti() : refresh())
  const apply = async (t: { tagId?: number; path?: string }) => {
    const sel = selectionDto()
    if (!sel) return
    if (t.tagId) pushRecentTags([t.tagId])
    await run(() => rpc('tags.apply', { sel, tagIds: t.tagId ? [t.tagId] : undefined, paths: t.path ? [t.path] : undefined }))
    after()
  }
  const remove = async (id: number) => {
    const sel = selectionDto()
    if (sel) await run(() => rpc('tags.remove', { sel, tagIds: [id] }))
    after()
  }
  const review = async (action: 'accept' | 'reject', tagIds?: number[], minConfidence?: number) => {
    const sel = selectionDto()
    if (sel) await run(() => rpc('tags.review', { sel, action, tagIds, minConfidence }))
    after()
  }
  const slotOf = new Map(slots.map((id, i) => [id, i + 1]))
  const recent = recentTags()
    .filter((id) => !chips.some((c) => c.id === id))
    .map((id) => allTags.find((t) => t.id === id))
    .filter((t): t is TagDTO => !!t)
    .slice(0, 6)
  const highConf = suggestions.filter((s) => (s.confidence ?? 0) >= acceptMin).length
  return (
    <Section title={multi ? tr('organize.panel.titleMulti', { count }) : tr('organize.tags')}>
      <div className="flex flex-wrap gap-1">
        {chips.map((c) => (
          <span key={c.id} className="group flex max-w-full items-center gap-1 rounded-md bg-elev px-1.5 py-0.5 text-[12px]" title={prettyPath(c.path)}>
            {colors.get(c.id) && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colors.get(c.id) ?? undefined }} />}
            <button
              className="truncate hover:underline"
              onClick={() => useApp.getState().go({ view: 'browse', source: { kind: 'tag', id: c.id }, label: c.name })}
            >
              {c.name}
            </button>
            {multi && <span className="text-faint">{tr('organize.panel.chipCount', { count: c.count, total: count })}</span>}
            {slotOf.has(c.id) && <span className="text-[10px] text-faint">{tr('organize.manager.slot', { slot: slotOf.get(c.id) })}</span>}
            <button aria-label={tr('organize.panel.removeAria', { name: c.name })} className="text-faint hover:text-fg" onClick={() => void remove(c.id)}>
              <X size={11} />
            </button>
          </span>
        ))}
        {!chips.length && <span className="text-[12px] text-faint">{tr('organize.panel.noTags')}</span>}
      </div>
      <TagInput onApply={(t) => void apply(t)} />
      {recent.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {recent.map((t) => (
            <button
              key={t.id}
              onClick={() => void apply({ tagId: t.id })}
              className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-elev hover:text-fg"
              title={tr('organize.panel.addTitle', { path: prettyPath(t.path) })}
            >
              + {t.name}
            </button>
          ))}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="mt-3">
          <div className={cx('mb-1 flex items-center gap-1', HEADING)}>
            <Sparkles size={11} /> {tr('organize.panel.suggested')}
            <div className="flex-1" />
            {highConf > 0 && (
              <button className="normal-case text-accent hover:underline" onClick={() => void review('accept', undefined, acceptMin)}>
                {tr('organize.panel.acceptAll', { min: Math.round(acceptMin * 100) / 100, count: highConf })}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {suggestions.map((s) => (
              <span
                key={s.tagId}
                className="flex items-center gap-1 rounded-md border border-dashed border-accent/60 px-1.5 py-0.5 text-[12px]"
                title={provenance(s, multi)}
              >
                <Sparkles size={10} className="text-accent" />
                {s.name}
                {s.confidence !== null && (
                  <span className="tabular text-faint">{tr('organize.panel.pct', { value: Math.round(s.confidence * 100) / 100 })}</span>
                )}
                <button
                  aria-label={tr('organize.panel.acceptAria', { name: s.name })}
                  className="text-ok hover:brightness-125"
                  onClick={() => void review('accept', [s.tagId])}
                >
                  <Check size={11} />
                </button>
                <button
                  aria-label={tr('organize.panel.rejectAria', { name: s.name })}
                  className="text-faint hover:text-err"
                  onClick={() => void review('reject', [s.tagId])}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}
