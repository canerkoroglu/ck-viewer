import { z } from 'zod'
import { t } from '@shared/i18n'
import { RuleNodeSchema, type QuerySpec, type RuleNode, type Source } from '@shared/query'
import type { AskNavDTO, CollectionScope, PayloadFields } from '@shared/contract/llm'
import { routeSearch } from '@shared/search-route'
import { core } from '../ctx'
import { closeQuery, idsOf, openQuery } from '../query'
import { countryNameOf } from '../util'
import { setting } from '../settings'
import { siglipFiles } from '../search/model'
import { formatDate } from '../fileops/template'
import type { ToolSchema, ToolSpec } from './adapters'
import { factsOf } from './queries'
import { allowedTags, cleanerFor, contextEntries } from './redact'

/**
 * "Ask about your library" tools (LLM-05): the model calls these over the local query engine. Every result passes the
 * request's payload policy (LLM-07): GPS, place names, person names and file names only when allowed; free text
 * scrubbed; never paths. Photo ids are opaque catalog numbers the model can hand back to `open_results`.
 */

export interface ToolContext {
  fields: PayloadFields
  /** Every person name in the catalog (masked in free text unless names are allowed). */
  names: string[]
  /** Semantic search is on and its model installed (free text routes there, SRCH-06). */
  semanticAvailable: boolean
  signal: AbortSignal
}

export interface ToolOutcome {
  /** JSON handed back to the model. */
  content: string
  /** One line shown under the answer ("Searched …: 132 photos"). */
  summary: string
  /** Egress-log names of what the result carried. */
  sent: string[]
  open?: AskNavDTO
}

const MAX_RESULT_CHARS = 12_000
const MAX_IDS = 50

/** Semantic search can run now: turned on and its model installed. */
export const semanticAvailable = (): boolean => setting('semantic.enabled') && siglipFiles() !== null

const SCOPE: ToolSchema = {
  type: 'object',
  description: 'Limit to one album, smart album or event (ids from list_albums / list_events).',
  properties: { kind: { type: 'string', enum: ['album', 'smart', 'event'] }, id: { type: 'integer' } },
  required: ['kind', 'id']
}
const QUERY: ToolSchema = {
  type: 'string',
  description: 'Structured search syntax from the system prompt, e.g. `year:2024 rating:>=4 tag:"Beach"`. Leave out to match everything.'
}
const ABOUT: ToolSchema = {
  type: 'string',
  description:
    'What the photos show, in plain words (e.g. "dog on a beach at sunset"). Uses on-device image understanding when available, otherwise keyword search over titles, captions, tags and places.'
}
const LIMIT = (max: number, what: string): ToolSchema => ({ type: 'integer', description: `How many ${what} to return (max ${max}).` })

export const COUNT_FIELDS = ['year', 'month', 'camera', 'lens', 'tag', 'person', 'country', 'city', 'rating', 'label', 'media_type', 'favorite'] as const
type CountField = (typeof COUNT_FIELDS)[number]

export const LIBRARY_TOOLS: ToolSpec[] = [
  {
    name: 'search_photos',
    description:
      'Find photos in the library. Returns the number of matches, up to 50 photo ids, the date range, and the allowed metadata of the first few photos.',
    parameters: {
      type: 'object',
      properties: { query: QUERY, about: ABOUT, in: SCOPE, limit: LIMIT(25, 'photos to describe (default 8)') }
    }
  },
  {
    name: 'count_by',
    description: 'Count matching photos grouped by a field (e.g. photos per year, per camera, per tag).',
    parameters: {
      type: 'object',
      properties: { field: { type: 'string', enum: [...COUNT_FIELDS] }, query: QUERY, about: ABOUT, in: SCOPE, limit: LIMIT(100, 'groups (default 20)') },
      required: ['field']
    }
  },
  {
    name: 'list_people',
    description: 'Named people in the library with photo counts.',
    parameters: { type: 'object', properties: { limit: LIMIT(200, 'people') } }
  },
  { name: 'list_places', description: 'Countries and cities with photo counts.', parameters: { type: 'object', properties: { limit: LIMIT(200, 'places') } } },
  {
    name: 'list_tags',
    description: 'The user’s tags with photo counts, most used first.',
    parameters: { type: 'object', properties: { limit: LIMIT(300, 'tags') } }
  },
  {
    name: 'list_albums',
    description: 'Albums and smart albums (ids usable as `in`).',
    parameters: { type: 'object', properties: { limit: LIMIT(200, 'albums') } }
  },
  {
    name: 'list_events',
    description: 'Detected events and trips, newest first (ids usable as `in`).',
    parameters: { type: 'object', properties: { year: { type: 'integer', description: 'Only events starting in this year.' }, limit: LIMIT(100, 'events') } }
  },
  {
    name: 'open_results',
    description:
      'Show photos to the user in the app’s grid: either explicit photo ids from earlier results, or a search. Call this when the user wants to see the photos.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'integer' }, description: 'Photo ids from earlier tool results.' },
        query: QUERY,
        about: ABOUT,
        in: SCOPE,
        label: { type: 'string', description: 'Short title for the result list.' }
      }
    }
  }
]

const Num = z.coerce.number().int()
const ScopeArg = z
  .object({ kind: z.enum(['album', 'smart', 'event']), id: Num })
  .nullable()
  .optional()
const SearchArgs = z.object({
  query: z.string().max(1000).nullable().optional(),
  about: z.string().max(500).nullable().optional(),
  in: ScopeArg
})
const LimitArg = (max: number, def: number) =>
  Num.min(0)
    .max(1000)
    .nullable()
    .optional()
    .transform((v) => Math.min(max, v ?? def))

const ARGS = {
  search_photos: SearchArgs.extend({ limit: LimitArg(25, 8) }),
  count_by: SearchArgs.extend({ field: z.enum(COUNT_FIELDS), limit: LimitArg(100, 20) }),
  list_people: z.object({ limit: LimitArg(200, 50) }),
  list_places: z.object({ limit: LimitArg(200, 50) }),
  list_tags: z.object({ limit: LimitArg(300, 100) }),
  list_albums: z.object({ limit: LimitArg(200, 100) }),
  list_events: z.object({ year: Num.nullable().optional(), limit: LimitArg(100, 30) }),
  open_results: SearchArgs.extend({ ids: z.array(Num).max(5000).nullable().optional(), label: z.string().max(200).nullable().optional() })
}
type ToolName = keyof typeof ARGS
type SearchInput = z.output<typeof SearchArgs>

class ToolError extends Error {}

const json = (v: unknown) => {
  const s = JSON.stringify(v)
  return s.length <= MAX_RESULT_CHARS ? s : `${s.slice(0, MAX_RESULT_CHARS)}…(truncated)`
}
const month = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : formatDate(ms, 'YYYY-MM'))

// --- Query building -----------------------------------------------------------------------------------------

interface NamedRow {
  name: string
}
interface SmartRow {
  name: string
  rule_json: string
}

/** Rule + source + local label of a collection scope; throws a ToolError the model can read when it does not exist. */
function scopeOf(s: CollectionScope): { rule: RuleNode; source: Source; label: string } {
  if (s.kind === 'album') {
    const a = core.sql.get<NamedRow>(`SELECT name FROM albums WHERE id = ? AND kind = 'album'`, s.id)
    if (!a) throw new ToolError(`No album with id ${s.id}`)
    return { rule: { field: 'album', cmp: 'in', value: [s.id] }, source: { kind: 'album', id: s.id }, label: a.name }
  }
  if (s.kind === 'smart') {
    const c = core.sql.get<SmartRow>('SELECT name, rule_json FROM collections WHERE id = ?', s.id)
    if (!c) throw new ToolError(`No smart album with id ${s.id}`)
    return { rule: RuleNodeSchema.parse(JSON.parse(c.rule_json)), source: { kind: 'smart', id: s.id }, label: c.name }
  }
  const e = core.sql.get<{ title: string }>('SELECT title FROM events WHERE id = ?', s.id)
  if (!e) throw new ToolError(`No event with id ${s.id}`)
  return { rule: { field: 'event', cmp: '=', value: s.id }, source: { kind: 'event', id: s.id }, label: e.title }
}

export interface BuiltQuery {
  spec: QuerySpec
  nav: Omit<AskNavDTO, 'count' | 'label'>
  semantic: boolean
  /** Local label (collection name or search words). */
  label: string
}

/** Routes a tool search: free text → semantic source when available, else keywords; scope → source or rule. */
export function buildQuery(a: SearchInput, semantic: boolean): BuiltQuery {
  const route = routeSearch(a.query ?? '', a.about ?? '', semantic)
  const scope = a.in ? scopeOf(a.in) : null
  let source: Source = { kind: 'builtin', key: 'all' }
  let rules: RuleNode | null = null
  if (route.semantic) {
    source = { kind: 'semantic', text: route.semantic }
    rules = scope?.rule ?? null
  } else if (scope) source = scope.source
  const spec: QuerySpec = { source, collapseStacks: false }
  if (rules) spec.rules = rules
  if (route.search) spec.text = route.search
  const words = [a.about, a.query].filter((s): s is string => !!s?.trim()).join(' · ')
  return { spec, nav: { source, rules, search: route.search }, semantic: !!route.semantic, label: [scope?.label, words].filter(Boolean).join(' · ') }
}

async function runQuery(spec: QuerySpec, signal: AbortSignal): Promise<number[]> {
  const r = await openQuery(spec, signal)
  try {
    return idsOf(r.queryId)
  } finally {
    closeQuery(r.queryId)
  }
}

// --- Results under the payload policy ------------------------------------------------------------------------

interface PhotoRow {
  id: number
  rating: number
  favorite: number
  media_type: string
  name: string | null
}

/** Allowed metadata of a few photos (keys like "Date", "Tags"); `sent` collects the field keys used. */
export function photoSummaries(ids: number[], ctx: Pick<ToolContext, 'fields' | 'names'>, sent: Set<string>): Record<string, unknown>[] {
  return ids.flatMap((id) => {
    const r = core.sql.get<PhotoRow>(
      `SELECT p.id, p.rating, p.favorite, p.media_type, (SELECT f.name FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) AS name
       FROM photos p WHERE p.id = ?`,
      id
    )
    if (!r) return []
    const out: Record<string, unknown> = { id: r.id, type: r.media_type, rating: r.rating, favorite: !!r.favorite }
    for (const e of contextEntries(factsOf(id, r.name ?? ''), ctx.fields, ctx.names)) {
      out[e.key] = e.value
      sent.add(e.field)
    }
    return [out]
  })
}

function dateRange(ids: number[]): { from: string | null; to: string | null } {
  const r = core.sql.get<{ lo: number | null; hi: number | null }>(
    'SELECT min(p.taken_local) AS lo, max(p.taken_local) AS hi FROM json_each(?) s JOIN photos p ON p.id = s.value',
    JSON.stringify(ids)
  )
  return { from: month(r?.lo), to: month(r?.hi) }
}

interface CountDef {
  /** Payload field that must be allowed (null = library state, always allowed). */
  need: keyof PayloadFields | null
  sql: string
  join?: string
  chrono?: boolean
}
const STRF = (f: string) => `strftime('${f}', p.taken_local / 1000, 'unixepoch')`
const COUNT_SQL: Record<CountField, CountDef> = {
  year: { need: 'date', sql: STRF('%Y'), chrono: true },
  month: { need: 'date', sql: STRF('%Y-%m'), chrono: true },
  camera: { need: 'camera', sql: 'coalesce(m.camera_model, m.camera_make)', join: 'JOIN photo_metadata m ON m.photo_id = p.id' },
  lens: { need: 'camera', sql: 'm.lens_model', join: 'JOIN photo_metadata m ON m.photo_id = p.id' },
  tag: {
    need: 'tags',
    sql: 't.name',
    join: `JOIN photo_tags pt ON pt.photo_id = p.id AND pt.status = 'accepted' JOIN tags t ON t.id = pt.tag_id AND t.kind <> 'category'`
  },
  person: { need: 'people', sql: 'pe.name', join: 'JOIN photo_people pp ON pp.photo_id = p.id JOIN people pe ON pe.id = pp.person_id AND pe.hidden = 0' },
  country: { need: 'place', sql: 'l.country_cc', join: 'JOIN photo_location l ON l.photo_id = p.id' },
  city: { need: 'place', sql: 'l.city', join: 'JOIN photo_location l ON l.photo_id = p.id' },
  rating: { need: null, sql: 'p.rating' },
  label: { need: null, sql: 'p.color_label' },
  media_type: { need: null, sql: 'p.media_type' },
  favorite: { need: null, sql: `CASE p.favorite WHEN 1 THEN 'favorite' ELSE 'not favorite' END` }
}

const NOT_ALLOWED: Record<keyof PayloadFields, string> = {
  date: 'Capture dates',
  camera: 'Camera models',
  tags: 'Tags',
  text: 'Titles and captions',
  place: 'Place names',
  gps: 'GPS coordinates',
  people: 'Person names',
  filename: 'File names'
}
const refuse = (f: keyof PayloadFields) => new ToolError(`${NOT_ALLOWED[f]} are not shared with you for this request; say so if the user needs them.`)

/** Groups of `field` over `ids` under the payload policy (person-name tags dropped, free text scrubbed). */
export function countBy(ids: number[], field: CountField, limit: number, ctx: Pick<ToolContext, 'fields' | 'names'>): { value: string; photos: number }[] {
  return countGroups(ids, field, limit, ctx).groups
}

/** `countBy` plus whether groups beyond `limit` were left out (chronological fields keep the newest). */
function countGroups(
  ids: number[],
  field: CountField,
  limit: number,
  ctx: Pick<ToolContext, 'fields' | 'names'>
): { groups: { value: string; photos: number }[]; truncated: boolean } {
  const d = COUNT_SQL[field]
  if (d.need && !ctx.fields[d.need]) throw refuse(d.need)
  const rows = core.sql.all<{ v: string | number; n: number }>(
    `SELECT ${d.sql} AS v, count(DISTINCT p.id) AS n FROM json_each(?) s JOIN photos p ON p.id = s.value ${d.join ?? ''}
     WHERE (${d.sql}) IS NOT NULL GROUP BY v ORDER BY ${d.chrono ? 'v DESC' : 'n DESC, v'} LIMIT ?`,
    JSON.stringify(ids),
    // Tags may lose person-name rows below: fetch a few more; one extra row tells whether groups were cut off.
    (field === 'tag' ? limit * 2 : limit) + 1
  )
  // Chronological fields keep the newest periods when limited, listed oldest first.
  if (d.chrono) rows.reverse()
  const clean = cleanerFor(ctx.fields, ctx.names)
  let out = rows.map((r) => ({ value: String(r.v), photos: r.n })).filter((r) => r.value.trim() !== '')
  if (field === 'tag') {
    const keep = new Set(
      allowedTags(
        out.map((r) => r.value),
        ctx.fields,
        ctx.names
      )
    )
    out = out.filter((r) => keep.has(r.value))
  }
  if (field === 'country') out = out.map((r) => ({ ...r, value: countryNameOf(r.value) ?? r.value }))
  else if (field !== 'person') out = out.map((r) => ({ ...r, value: clean(r.value) }))
  const truncated = out.length > limit
  return { groups: d.chrono ? out.slice(-limit) : out.slice(0, limit), truncated }
}

// --- Tools ---------------------------------------------------------------------------------------------------

async function searchPhotos(a: z.output<(typeof ARGS)['search_photos']>, ctx: ToolContext): Promise<ToolOutcome> {
  const q = buildQuery(a, ctx.semanticAvailable)
  const ids = await runQuery(q.spec, ctx.signal)
  const sent = new Set<string>(['photo_counts', 'photo_ids'])
  const result: Record<string, unknown> = {
    count: ids.length,
    search: q.semantic ? 'semantic (ranked by similarity)' : 'filters and keywords',
    ids: ids.slice(0, MAX_IDS)
  }
  if (ctx.fields.date && ids.length) {
    result.dateRange = dateRange(ids)
    sent.add('date')
  }
  result.photos = photoSummaries(ids.slice(0, a.limit), ctx, sent)
  const summary = q.label ? t('core.llm.steps.searched', { label: q.label, count: ids.length }) : t('core.llm.steps.searchedAll', { count: ids.length })
  return { content: json(result), summary, sent: [...sent] }
}

async function countByTool(a: z.output<(typeof ARGS)['count_by']>, ctx: ToolContext): Promise<ToolOutcome> {
  const q = buildQuery(a, ctx.semanticAvailable)
  const ids = await runQuery(q.spec, ctx.signal)
  const { groups, truncated } = countGroups(ids, a.field, a.limit, ctx)
  const need = COUNT_SQL[a.field].need
  return {
    content: json({ total: ids.length, field: a.field, groups, ...(truncated ? { truncated: true } : {}) }),
    summary: q.label
      ? t('core.llm.steps.countedLabel', { count: ids.length, field: a.field.replace('_', ' '), label: q.label })
      : t('core.llm.steps.counted', { count: ids.length, field: a.field.replace('_', ' ') }),
    sent: ['photo_counts', ...(need ? [need] : [])]
  }
}

function listPeople(limit: number, ctx: ToolContext): ToolOutcome {
  if (!ctx.fields.people) throw refuse('people')
  const rows = core.sql.all<{ id: number; name: string; photos: number }>(
    `SELECT pe.id, pe.name, count(*) AS photos FROM people pe JOIN photo_people pp ON pp.person_id = pe.id JOIN photos p ON p.id = pp.photo_id AND p.hidden = 0
     WHERE pe.hidden = 0 AND trim(pe.name) <> '' GROUP BY pe.id ORDER BY photos DESC, pe.name LIMIT ?`,
    limit
  )
  return { content: json({ people: rows }), summary: t('core.llm.steps.people', { count: rows.length }), sent: ['people', 'photo_counts'] }
}

function listPlaces(limit: number, ctx: ToolContext): ToolOutcome {
  if (!ctx.fields.place) throw refuse('place')
  const rows = core.sql.all<{ cc: string | null; city: string | null; n: number }>(
    `SELECT l.country_cc AS cc, l.city, count(*) AS n FROM photo_location l JOIN photos p ON p.id = l.photo_id AND p.hidden = 0
     WHERE l.country_cc IS NOT NULL GROUP BY l.country_cc, l.city ORDER BY n DESC LIMIT ?`,
    limit
  )
  const places = rows.map((r) => ({ country: countryNameOf(r.cc!) ?? r.cc, city: r.city, photos: r.n }))
  return { content: json({ places }), summary: t('core.llm.steps.places', { count: places.length }), sent: ['place', 'photo_counts'] }
}

function listTags(limit: number, ctx: ToolContext): ToolOutcome {
  if (!ctx.fields.tags) throw refuse('tags')
  const rows = core.sql.all<{ id: number; name: string; photos: number }>(
    `SELECT t.id, t.name, count(*) AS photos FROM tags t JOIN photo_tags pt ON pt.tag_id = t.id AND pt.status = 'accepted' JOIN photos p ON p.id = pt.photo_id AND p.hidden = 0
     WHERE t.kind IN ('user','imported','ai_vocab') GROUP BY t.id ORDER BY photos DESC, t.name LIMIT ?`,
    limit * 2
  )
  const keep = new Set(
    allowedTags(
      rows.map((r) => r.name),
      ctx.fields,
      ctx.names
    )
  )
  const clean = cleanerFor(ctx.fields, ctx.names)
  const tags = rows
    .filter((r) => keep.has(r.name))
    .slice(0, limit)
    .map((r) => ({ ...r, name: clean(r.name) }))
  return { content: json({ tags }), summary: t('core.llm.steps.tags', { count: tags.length }), sent: ['tags', 'photo_counts'] }
}

function listAlbums(limit: number, ctx: ToolContext): ToolOutcome {
  const clean = cleanerFor(ctx.fields, ctx.names)
  const albums = core.sql.all<{ id: number; name: string; photos: number }>(
    `SELECT a.id, a.name, (SELECT count(*) FROM album_photos ap WHERE ap.album_id = a.id) AS photos FROM albums a WHERE a.kind = 'album' ORDER BY a.name LIMIT ?`,
    limit
  )
  const smart = core.sql.all<{ id: number; name: string }>(`SELECT id, name FROM collections WHERE builtin_key IS NULL ORDER BY name LIMIT ?`, limit)
  return {
    content: json({
      albums: albums.map((a) => ({ kind: 'album', id: a.id, name: clean(a.name), photos: a.photos })),
      smartAlbums: smart.map((s) => ({ kind: 'smart', id: s.id, name: clean(s.name) }))
    }),
    summary: t('core.llm.steps.albums', { count: albums.length + smart.length }),
    sent: ['collection_names']
  }
}

interface EventRow {
  id: number
  kind: string
  title: string
  user_title: number
  start_local: number
  end_local: number
  photo_count: number
  place_name: string | null
}

function listEvents(a: z.output<(typeof ARGS)['list_events']>, ctx: ToolContext): ToolOutcome {
  const rows = core.sql.all<EventRow>(
    `SELECT e.id, e.kind, e.title, e.user_title, e.start_local, e.end_local, count(*) AS photo_count, e.place_name FROM events e
     JOIN photos p ON p.event_id = e.id AND p.hidden = 0
     WHERE (? IS NULL OR strftime('%Y', e.start_local / 1000, 'unixepoch') = printf('%04d', ?)) GROUP BY e.id ORDER BY e.start_local DESC LIMIT ?`,
    a.year ?? null,
    a.year ?? null,
    a.limit
  )
  const clean = cleanerFor(ctx.fields, ctx.names)
  const sent = new Set<string>(['photo_counts'])
  const events = rows.map((r) => {
    const e: Record<string, unknown> = { id: r.id, kind: r.kind, photos: r.photo_count }
    // Generated titles name the place ("Trip to Italy"): only with place names allowed; typed titles are user text.
    if (ctx.fields.text && (r.user_title === 1 || ctx.fields.place)) {
      e.title = clean(r.title)
      sent.add('text')
    }
    if (ctx.fields.place && r.place_name) {
      e.place = r.place_name
      sent.add('place')
    }
    if (ctx.fields.date) {
      e.from = month(r.start_local)
      e.to = month(r.end_local)
      sent.add('date')
    }
    return e
  })
  return { content: json({ events }), summary: t('core.llm.steps.events', { count: events.length }), sent: [...sent] }
}

async function openResults(a: z.output<(typeof ARGS)['open_results']>, ctx: ToolContext): Promise<ToolOutcome> {
  if (a.ids?.length) {
    const known = core.sql.col(`SELECT p.id FROM json_each(?) s JOIN photos p ON p.id = s.value`, JSON.stringify(a.ids))
    const order = new Map(a.ids.map((id, i) => [id, i]))
    known.sort((x, y) => order.get(x)! - order.get(y)!)
    const label = a.label?.trim() || t('core.llm.result.assistantResults')
    return {
      content: json({ shown: known.length }),
      summary: t('core.llm.steps.showed', { count: known.length }),
      sent: [],
      open: { source: { kind: 'ids', ids: known, label }, rules: null, search: '', label, count: known.length }
    }
  }
  const q = buildQuery(a, ctx.semanticAvailable)
  const ids = await runQuery(q.spec, ctx.signal)
  const label = a.label?.trim() || q.label || t('core.llm.result.assistantResults')
  return {
    content: json({ shown: ids.length }),
    summary: t('core.llm.steps.showed', { count: ids.length }),
    sent: ['photo_counts'],
    open: { ...q.nav, label, count: ids.length }
  }
}

type Handler<K extends ToolName> = (a: z.output<(typeof ARGS)[K]>, ctx: ToolContext) => ToolOutcome | Promise<ToolOutcome>
const HANDLERS: { [K in ToolName]: Handler<K> } = {
  search_photos: searchPhotos,
  count_by: countByTool,
  list_people: (a, ctx) => listPeople(a.limit, ctx),
  list_places: (a, ctx) => listPlaces(a.limit, ctx),
  list_tags: (a, ctx) => listTags(a.limit, ctx),
  list_albums: (a, ctx) => listAlbums(a.limit, ctx),
  list_events: listEvents,
  open_results: openResults
}

/** Runs one tool call; failures (bad arguments, disallowed fields, unknown ids) become an error the model reads. */
/** `raw` is null when the provider sent arguments that were not valid JSON (see adapters.ts parseArgs). */
export async function runTool(name: string, raw: Record<string, unknown> | null, ctx: ToolContext): Promise<ToolOutcome> {
  const fail = (msg: string): ToolOutcome => ({ content: json({ error: msg }), summary: `${name}: ${msg}`, sent: [] })
  if (!Object.hasOwn(ARGS, name)) return fail(`Unknown tool ${name}`)
  if (raw === null) return fail('Arguments were not valid JSON')
  const tool = name as ToolName
  const parsed = ARGS[tool].safeParse(raw)
  if (!parsed.success) return fail(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'args'} ${i.message}`).join('; ')}`)
  try {
    // ARGS[tool] parsed the arguments for HANDLERS[tool]: the pair is correlated by `tool`.
    return await (HANDLERS[tool] as Handler<ToolName>)(parsed.data as never, ctx)
  } catch (e) {
    // Tool failures go back to the model as data (it can retry or explain); nothing is thrown to the user.
    return fail(e instanceof Error ? e.message : String(e))
  }
}
