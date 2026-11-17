import { z } from 'zod'
import { and, type RuleNode, type Source } from '@shared/query'
import type { Settings } from '@shared/contract/settings'
import { getLocale, t } from '@shared/i18n'

/**
 * Saved searches (Go to bar): user searches stored in the `search.saved` setting (smart-album backed when the
 * state is representable as rules) and built-in relative searches whose rules are recomputed every time they
 * are opened. Pure (no DOM / RPC) — unit-tested in tests/goto-saved.test.ts.
 */

export type SavedSearch = Settings['search.saved'][number]

export const BUILTIN_SEARCHES = ['rated_last_month', 'picks_week', 'unrated_last_import', 'videos_year', 'person_year'] as const
export type BuiltinSearchKey = (typeof BUILTIN_SEARCHES)[number]

/** Serializable reference (also kept in Go to recents); resolved to rules at open time. */
export type SavedRef = { kind: 'user'; id: string } | { kind: 'builtin'; key: BuiltinSearchKey; person?: { id: number; name: string } }

export const SavedRefSchema: z.ZodType<SavedRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string() }),
  z.object({ kind: z.literal('builtin'), key: z.enum(BUILTIN_SEARCHES), person: z.object({ id: z.number(), name: z.string() }).optional() })
])

/** What opening a search does: browse `source` with `rules` as filters and `text` in the search box. */
export interface SearchTarget {
  source: Source
  rules: RuleNode | null
  text: string
  label: string
}

export interface RelativeContext {
  /** Renderer-local "now". */
  now: Date
  /** Latest import session (imported_at, UTC ms). */
  lastImport: { start: number; end: number; count: number } | null
  /** Top named people (template "Photos of <person> this year"). */
  people: { id: number; name: string }[]
}

export interface BuiltinEntry {
  ref: Extract<SavedRef, { kind: 'builtin' }>
  name: string
  sub: string
}

const DAY = 86_400_000

interface Formats {
  locale: string
  month: Intl.DateTimeFormat
  week: Intl.DateTimeFormat
  import: Intl.DateTimeFormat
}
let formats: Formats | null = null
/** Date formats of the active locale (built on first use: the locale is set at startup). */
function fmt(): Formats {
  const locale = getLocale()
  if (formats?.locale !== locale)
    formats = {
      locale,
      month: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      week: new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
      import: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    }
  return formats
}

/** "May 2025" for a calendar month (`m` 1-based). */
export const monthLabel = (y: number, m: number): string => fmt().month.format(new Date(Date.UTC(y, m - 1, 1)))

/** `now`'s wall-clock date as "local as UTC" midnight (the taken_local convention) + ISO weekday (Mon = 0). */
export function wallDay(now: Date): { y: number; m: number; d: number; midnight: number; weekday: number } {
  const y = now.getFullYear()
  const m = now.getMonth() + 1
  const d = now.getDate()
  return { y, m, d, midnight: Date.UTC(y, m - 1, d), weekday: (now.getDay() + 6) % 7 }
}

/** Previous calendar month as rules-sql `taken month` value ("YYYY-M"). */
export function lastMonth(now: Date): { y: number; m: number } {
  const { y, m } = wallDay(now)
  return m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }
}

/** [Monday 00:00, next Monday 00:00) of the current ISO week, wall clock as UTC ms. */
export function weekBounds(now: Date): [number, number] {
  const { midnight, weekday } = wallDay(now)
  const start = midnight - weekday * DAY
  return [start, start + 7 * DAY]
}

const ALL: Source = { kind: 'builtin', key: 'all' }

/** Rules for a built-in relative search, computed against `ctx.now`; null when it cannot apply (no import yet, unknown person). */
export function builtinTarget(ref: Extract<SavedRef, { kind: 'builtin' }>, ctx: RelativeContext): SearchTarget | null {
  const { y } = wallDay(ctx.now)
  switch (ref.key) {
    case 'rated_last_month': {
      const lm = lastMonth(ctx.now)
      return {
        source: ALL,
        rules: and({ field: 'rating', cmp: '>=', value: 4 }, { field: 'taken', cmp: 'month', value: `${lm.y}-${lm.m}` }),
        text: '',
        label: t('goto.builtin.ratedLabel', { month: monthLabel(lm.y, lm.m) })
      }
    }
    case 'picks_week': {
      const [a, b] = weekBounds(ctx.now)
      return {
        source: { kind: 'builtin', key: 'picks' },
        rules: and({ field: 'taken', cmp: '>=', value: a }, { field: 'taken', cmp: '<', value: b }),
        text: '',
        label: t('goto.builtin.picksWeek')
      }
    }
    case 'unrated_last_import': {
      const imp = ctx.lastImport
      if (!imp) return null
      return {
        source: { kind: 'builtin', key: 'unrated' },
        rules: and({ field: 'imported', cmp: '>=', value: imp.start }, { field: 'imported', cmp: '<=', value: imp.end }),
        text: '',
        label: t('goto.builtin.unratedImport')
      }
    }
    case 'videos_year':
      return {
        source: { kind: 'builtin', key: 'videos' },
        rules: { field: 'taken', cmp: 'year', value: y },
        text: '',
        label: t('goto.builtin.videosLabel', { year: String(y) })
      }
    case 'person_year': {
      const p = ref.person
      if (!p) return null
      return {
        source: { kind: 'person', id: p.id },
        rules: { field: 'taken', cmp: 'year', value: y },
        text: '',
        label: t('goto.builtin.personLabel', { name: p.name, year: String(y) })
      }
    }
  }
}

/** The built-in relative searches offered right now (person template expanded for the top people). */
export function builtinSearches(ctx: RelativeContext): BuiltinEntry[] {
  const { y } = wallDay(ctx.now)
  const lm = lastMonth(ctx.now)
  const out: BuiltinEntry[] = [
    { ref: { kind: 'builtin', key: 'rated_last_month' }, name: t('goto.builtin.ratedName'), sub: monthLabel(lm.y, lm.m) },
    {
      ref: { kind: 'builtin', key: 'picks_week' },
      name: t('goto.builtin.picksWeek'),
      sub: t('goto.builtin.since', { date: fmt().week.format(new Date(weekBounds(ctx.now)[0])) })
    }
  ]
  if (ctx.lastImport)
    out.push({
      ref: { kind: 'builtin', key: 'unrated_last_import' },
      name: t('goto.builtin.unratedImport'),
      sub: t('goto.builtin.importSub', { count: ctx.lastImport.count, date: fmt().import.format(new Date(ctx.lastImport.end)) })
    })
  out.push({ ref: { kind: 'builtin', key: 'videos_year' }, name: t('goto.builtin.videosYear'), sub: String(y) })
  for (const p of ctx.people)
    out.push({
      ref: { kind: 'builtin', key: 'person_year', person: { id: p.id, name: p.name } },
      name: t('goto.builtin.personYear', { name: p.name }),
      sub: String(y)
    })
  return out
}

/** A user search opens its smart album while that still exists, otherwise the stored source + filters + text. */
export function savedTarget(s: SavedSearch, smartIds: ReadonlySet<number>): SearchTarget {
  if (s.smartId !== null && smartIds.has(s.smartId)) return { source: { kind: 'smart', id: s.smartId }, rules: null, text: '', label: s.name }
  return { source: s.source, rules: s.rules, text: s.text, label: s.name }
}

export const refKey = (r: SavedRef): string => (r.kind === 'user' ? `saved:${r.id}` : `builtin:${r.key}${r.person ? `:${r.person.id}` : ''}`)

/** Rename one entry (trimmed, non-empty, ≤ 200 chars); unknown ids or blank names leave the list unchanged. */
export function renameSaved(list: SavedSearch[], id: string, name: string): SavedSearch[] {
  const n = name.trim()
  return n ? list.map((s) => (s.id === id ? { ...s, name: n.slice(0, 200) } : s)) : list
}
