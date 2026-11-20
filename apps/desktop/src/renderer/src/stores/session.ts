import { z } from 'zod'
import { catalogKeys, t, translations, type MessageKey } from '@shared/i18n'
import { RuleNodeSchema, SORT_KEYS, SourceSchema, type RuleNode, type Source } from '@shared/query'
import { VIEW_MEMORY_CAP, ViewPrefsSchema, type ViewPrefs } from '@shared/contract/settings'

/**
 * Pure session / view-memory logic (no DOM, no store): what "restore last session" saves and how per-folder view
 * options are keyed, chosen and capped. stores/app.ts wires it to localStorage and the catalog settings.
 */

export const VIEW_KEYS = [
  'browse',
  'people',
  'person',
  'cluster',
  'review',
  'map',
  'events',
  'duplicates',
  'settings',
  'tags',
  'import',
  'culling',
  'memories',
  'cull',
  'stack',
  'trash'
] as const
export type ViewKey = (typeof VIEW_KEYS)[number]

export const SESSION_KEY = 'ck.session'
/** Explicit selections larger than this are not saved (a select-all descriptor always is). */
export const SESSION_MAX_SELECTION = 2000
/** `ids` sources (pasted lists, "show selection") larger than this restore as All Photos instead. */
const SESSION_MAX_SOURCE_IDS = 5000

const Sort = z.object({ key: z.enum(SORT_KEYS), dir: z.enum(['asc', 'desc']) }).strict()
type SortValue = z.infer<typeof Sort>

export const SessionSchema = z
  .object({
    v: z.literal(1),
    nav: z
      .object({
        view: z.enum(VIEW_KEYS),
        source: SourceSchema,
        label: z.string().max(500),
        params: z.record(z.string(), z.unknown()).optional()
      })
      .strict(),
    layout: z.enum(['grid', 'list', 'timeline']),
    sort: Sort.nullable(),
    filters: RuleNodeSchema.nullable(),
    search: z.string().max(2000),
    focusId: z.number().int().nullable(),
    /** Selection: explicit ids, or all-of-query minus `exclude`. */
    sel: z
      .object({ all: z.boolean(), ids: z.array(z.number().int()).max(SESSION_MAX_SELECTION), exclude: z.array(z.number().int()).max(SESSION_MAX_SELECTION) })
      .strict()
      .nullable(),
    /** Photo to scroll back to: the focused one, else the first visible. */
    anchorId: z.number().int().nullable(),
    savedAt: z.number()
  })
  .strict()
export type SessionSnapshot = z.infer<typeof SessionSchema>

export interface SessionInput {
  nav: { view: ViewKey; source: Source; label: string; params?: Record<string, unknown> }
  layout: 'grid' | 'list' | 'timeline'
  sort: SortValue | null
  filters: RuleNode | null
  search: string
  focusId: number | null
  sel: { all: boolean; ids: Iterable<number>; exclude: Iterable<number> }
  anchorId: number | null
}

const ALL: Source = { kind: 'builtin', key: 'all' }
const PlainParams = z.record(z.string(), z.unknown())

/** Views whose label names user content (folder, album, person, stack…), never relabeled from the catalog. */
const CONTENT_LABEL_VIEWS: Partial<Record<ViewKey, true>> = { browse: true, person: true, cull: true, culling: true, stack: true }
let catalogText: Map<string, MessageKey> | null = null

/**
 * Label to show for a restored navigation entry. Built-in places (All Photos, Map, Events, Settings…) were saved as
 * catalog text in the language of that session; they are shown in the current language. Labels of user content are
 * kept as saved (only built-in sources and views whose label is not content are looked up).
 */
export function localizedNavLabel(nav: { view: ViewKey; source: Source; label: string }): string {
  if (CONTENT_LABEL_VIEWS[nav.view] && !(nav.view === 'browse' && nav.source.kind === 'builtin')) return nav.label
  if (!catalogText) {
    catalogText = new Map()
    for (const key of catalogKeys() as MessageKey[])
      for (const text of translations(key)) if (!text.includes('{') && !catalogText.has(text)) catalogText.set(text, key)
  }
  const key = catalogText.get(nav.label)
  return key ? t(key) : nav.label
}

/** JSON-safe copy of navigation params (non-serialisable params are dropped rather than breaking the save). */
function plainParams(p: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!p) return undefined
  try {
    const out = PlainParams.safeParse(JSON.parse(JSON.stringify(p)))
    return out.success ? out.data : undefined
  } catch {
    /* cyclic / BigInt params cannot be saved: restore without them */
    return undefined
  }
}

export function serializeSession(s: SessionInput, now = Date.now()): SessionSnapshot {
  const bigIds = s.nav.source.kind === 'ids' && s.nav.source.ids.length > SESSION_MAX_SOURCE_IDS
  const ids = [...s.sel.ids]
  const exclude = [...s.sel.exclude]
  const selOk = s.sel.all ? exclude.length <= SESSION_MAX_SELECTION : ids.length > 0 && ids.length <= SESSION_MAX_SELECTION
  return {
    v: 1,
    nav: bigIds
      ? { view: 'browse', source: ALL, label: t('shell.sidebar.builtin.all') }
      : { view: s.nav.view, source: s.nav.source, label: s.nav.label.slice(0, 500), params: plainParams(s.nav.params) },
    layout: s.layout,
    sort: s.sort,
    filters: s.filters,
    search: s.search.slice(0, 2000),
    focusId: s.focusId,
    sel: selOk && (s.sel.all || ids.length) ? { all: s.sel.all, ids: s.sel.all ? [] : ids, exclude: s.sel.all ? exclude : [] } : null,
    anchorId: s.anchorId ?? s.focusId,
    savedAt: now
  }
}

/** Validated snapshot, or null for missing / corrupt / older-format data. */
export function parseSession(raw: string | null): SessionSnapshot | null {
  if (!raw) return null
  try {
    const r = SessionSchema.safeParse(JSON.parse(raw))
    return r.success ? r.data : null
  } catch {
    /* not JSON: no saved session */
    return null
  }
}

export type StartScreen = 'last' | 'browse' | 'memories'

/** What launch shows: the saved session (when chosen and valid), memories, or All Photos (null). */
export function startupPlan(start: StartScreen, snap: SessionSnapshot | null): { kind: 'session'; snap: SessionSnapshot } | { kind: 'memories' } | null {
  if (start === 'memories') return { kind: 'memories' }
  if (start === 'last' && snap) return { kind: 'session', snap }
  return null
}

// ---------------------------------------------------------------------------------------------
// Per-folder view memory

export type ViewMemory = Record<string, ViewPrefs & { at: number }>

/** Memory key for folder/root sources (`{"kind":"folder","id":7}`; recursion does not matter); null for every other source. */
export function sourceKey(s: Source): string | null {
  return s.kind === 'folder' || s.kind === 'root' ? JSON.stringify({ kind: s.kind, id: s.id }) : null
}

/** Options a source opens with: its own memory, else the folder default, else the general (non-folder) options. */
export function prefsFor(source: Source, memory: ViewMemory, folderDefault: ViewPrefs | null, general: ViewPrefs): ViewPrefs {
  const key = sourceKey(source)
  if (!key) return general
  const m = memory[key]
  if (m) return { layout: m.layout, sort: m.sort, tileStyle: m.tileStyle, thumbSize: m.thumbSize }
  return folderDefault ?? general
}

export function samePrefs(a: ViewPrefs, b: ViewPrefs): boolean {
  return a.layout === b.layout && a.tileStyle === b.tileStyle && a.thumbSize === b.thumbSize && a.sort?.key === b.sort?.key && a.sort?.dir === b.sort?.dir
}

/** Remember `prefs` for `key`; past `cap` entries the least recently changed are dropped. */
export function rememberPrefs(memory: ViewMemory, key: string, prefs: ViewPrefs, now = Date.now(), cap = VIEW_MEMORY_CAP): ViewMemory {
  const next: ViewMemory = { ...memory, [key]: { ...ViewPrefsSchema.parse(prefs), at: now } }
  const keys = Object.keys(next)
  if (keys.length <= cap) return next
  const drop = keys.sort((a, b) => next[a].at - next[b].at).slice(0, keys.length - cap)
  for (const k of drop) delete next[k]
  return next
}
