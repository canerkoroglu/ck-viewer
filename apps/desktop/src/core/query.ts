import { randomUUID } from 'node:crypto'
import { RpcError } from '@shared/rpc'
import { and, type QuerySpec, type RuleNode, type Source } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import type { TileDTO, SelectionDTO } from '@shared/types'
import type { DateBucket, QueryOpenResult } from '@shared/contract'
import { thumbHashToB64 } from './util'
import { core } from './ctx'
import { builtinRule, compileRule, type Compiled } from './rules-sql'
import { setting } from './settings'
import { expandedStacks, membership } from './stacks/store'
import { collapseStacks } from './stacks/collapse'

/**
 * Query engine (DATABASE_DESIGN §8.1): materialise the ordered id list once per open query
 * (Int32Array, ~400 KB per 100k photos), serve tile windows by index range.
 */

export interface RankedIds {
  ids: number[]
  scores?: number[]
  label?: string
}
/** Async sources computed outside SQL (semantic search, find similar). Registered by feature modules. */
export type SourceResolver = (src: Source, signal: AbortSignal) => Promise<RankedIds>
const resolvers = new Map<string, SourceResolver>()
export function registerSourceResolver(kind: Source['kind'], fn: SourceResolver): void {
  resolvers.set(kind, fn)
}

/** Additional SQL-backed sources registered by feature modules (e.g. cluster, dupgroup). */
export type SourceCompiler = (src: Source) => { rule?: RuleNode; join?: Compiled; order?: string; label?: string }
const compilers = new Map<string, SourceCompiler>()
export function registerSourceCompiler(kind: Source['kind'], fn: SourceCompiler): void {
  compilers.set(kind, fn)
}

/** Materialised result before stack collapse (kept so inline expansion can re-collapse without re-querying). */
interface BaseResult {
  ids: Int32Array
  taken: Float64Array
  scores: Float32Array | null
  collapse: boolean
}

interface StackView {
  ids: Int32Array
  taken: Float64Array
  scores: Float32Array | null
  /** Head photo id → stack id + matching member count. */
  heads: Map<number, { stackId: number; count: number }>
  /** Photos shown because their stack is expanded inline. */
  open: Set<number>
}

interface OpenQuery extends StackView {
  id: string
  spec: QuerySpec
  /** null = stacks don't apply (stack source). */
  base: BaseResult | null
  usedAt: number
}

/** Sources listing explicit photos: never collapsed (a stack's own members, a selection, a duplicate group). */
const NO_COLLAPSE: Partial<Record<Source['kind'], true>> = { stack: true, ids: true, dupgroup: true }
const STACK_LABEL = { raw_jpeg: 'RAW + JPEG', burst: 'Burst', manual: 'Stack' } as const

/**
 * Stack collapse (one tile per stack; expanded stacks inline after their head). Selections and actions on a
 * collapsed tile therefore resolve to that tile only (the cover) — expand the stack to act on members.
 */
function applyStacks(base: BaseResult): StackView {
  const m = membership()
  const same: StackView = { ids: base.ids, taken: base.taken, scores: base.scores, heads: new Map(), open: new Set() }
  if (!m.size) return same
  const r = collapseStacks(base.ids, (id) => m.get(id), { collapse: base.collapse, expanded: expandedStacks })
  if (r.order.length === base.ids.length && !r.open.size) return { ...same, heads: r.heads }
  return {
    ids: Int32Array.from(r.order, (i) => base.ids[i]),
    taken: Float64Array.from(r.order, (i) => base.taken[i]),
    scores: base.scores ? Float32Array.from(r.order, (i) => base.scores![i]) : null,
    heads: r.heads,
    open: r.open
  }
}

const open = new Map<string, OpenQuery>()
const MAX_OPEN = 12

function sourceRule(src: Source): { rule: RuleNode | null; order?: string; label?: string; manual?: Compiled } {
  switch (src.kind) {
    case 'builtin':
      return {
        rule: builtinRule(src.key),
        order: src.key === 'recent_viewed' ? 'p.last_viewed_at DESC' : src.key === 'recent_imported' ? 'p.imported_at DESC, p.id DESC' : undefined
      }
    case 'folder':
      return { rule: { field: 'folder', cmp: src.recursive ? 'in' : 'has_exact', value: src.id } }
    case 'root':
      return { rule: { field: 'root', cmp: '=', value: src.id } }
    case 'album':
      return {
        rule: { field: 'album', cmp: 'in', value: [src.id] },
        manual: { sql: '(SELECT ap.position FROM album_photos ap WHERE ap.album_id = ? AND ap.photo_id = p.id)', params: [src.id] }
      }
    case 'smart': {
      const row = core.sql.q('SELECT rule_json, name FROM collections WHERE id = ?').get(src.id) as { rule_json: string; name: string } | undefined
      if (!row) throw new RpcError('NOT_FOUND', 'Smart album not found')
      return { rule: JSON.parse(row.rule_json) as RuleNode, label: row.name }
    }
    case 'tag':
      return { rule: { field: 'tag', cmp: 'has', value: [src.id] } }
    case 'person':
      return { rule: { field: 'person', cmp: 'has', value: [src.id] } }
    case 'place': {
      const rules: RuleNode[] = [{ field: 'country', cmp: '=', value: src.cc }]
      if (src.admin1) rules.push({ field: 'admin1', cmp: '=', value: src.admin1 })
      if (src.city) rules.push({ field: 'city', cmp: '=', value: src.city })
      return { rule: and(...rules) }
    }
    case 'event':
      return { rule: { field: 'event', cmp: '=', value: src.id }, order: 'p.taken_local ASC, p.id ASC' }
    case 'year':
      return {
        rule: src.month ? { field: 'taken', cmp: 'month', value: `${src.year}-${src.month}` } : { field: 'taken', cmp: 'year', value: src.year }
      }
    case 'bbox':
      return { rule: { field: 'bbox', cmp: 'in', value: [src.minLat, src.minLon, src.maxLat, src.maxLon] } }
    case 'stack': {
      const s = core.sql.q('SELECT kind, cover_photo_id FROM stacks WHERE id = ?').get(src.id) as
        { kind: keyof typeof STACK_LABEL; cover_photo_id: number | null } | undefined
      if (!s) throw new RpcError('NOT_FOUND', 'Stack not found')
      const ids = (core.sql.q('SELECT id FROM photos WHERE stack_id = ?').raw(true).all(src.id) as [number][]).map((r) => r[0])
      const cover = s.cover_photo_id === null ? null : Math.trunc(Number(s.cover_photo_id))
      return {
        rule: { field: 'ids', cmp: 'in', value: ids },
        // cover is an integer read from the catalog, safe to inline
        order: `${cover === null ? '' : `CASE WHEN p.id = ${cover} THEN 0 ELSE 1 END, `}p.taken_local ASC, p.id ASC`,
        label: `${STACK_LABEL[s.kind]} · ${ids.length} photos`
      }
    }
    default: {
      const c = compilers.get(src.kind)
      if (!c) throw new RpcError('VALIDATION', `Source ${src.kind} not available`)
      const r = c(src)
      return { rule: r.rule ?? null, order: r.order, label: r.label }
    }
  }
}

function orderBy(spec: QuerySpec, fallback?: string, manual?: Compiled): { sql: string; params: unknown[] } {
  const s = spec.sort
  if (!s)
    return { sql: fallback ?? (manual ? `${manual.sql} ASC, p.id ASC` : 'p.taken_local DESC, p.id DESC'), params: manual && !fallback ? manual.params : [] }
  const dir = s.dir === 'asc' ? 'ASC' : 'DESC'
  switch (s.key) {
    case 'taken':
      return { sql: `p.taken_local ${dir}, p.id ${dir}`, params: [] }
    case 'imported':
      return { sql: `p.imported_at ${dir}, p.id ${dir}`, params: [] }
    case 'name':
      return { sql: `(SELECT f.name_fold FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) ${dir}, p.id ${dir}`, params: [] }
    case 'rating':
      return { sql: `p.rating ${dir}, p.taken_local DESC, p.id DESC`, params: [] }
    case 'size':
      return { sql: `(SELECT f.size FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) ${dir}, p.id ${dir}`, params: [] }
    case 'modified':
      return { sql: `(SELECT f.mtime_ms FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) ${dir}, p.id ${dir}`, params: [] }
    case 'manual':
      return manual ? { sql: `${manual.sql} ${dir}, p.id ASC`, params: manual.params } : { sql: `p.taken_local DESC, p.id DESC`, params: [] }
    case 'random':
      return { sql: `((p.id * 2654435761) % 4294967296) ${dir}`, params: [] }
    case 'score':
      return { sql: fallback ?? 'p.taken_local DESC', params: [] }
  }
}

function evict(): void {
  if (open.size <= MAX_OPEN) return
  const oldest = [...open.values()].sort((a, b) => a.usedAt - b.usedAt).slice(0, open.size - MAX_OPEN)
  for (const q of oldest) open.delete(q.id)
}

export async function openQuery(spec: QuerySpec, signal: AbortSignal, reuseId?: string): Promise<QueryOpenResult> {
  const rules: RuleNode[] = []
  let label: string | undefined
  let ranked: RankedIds | null = null
  let order: { sql: string; params: unknown[] }
  const src = spec.source
  if (src.kind === 'ids') {
    ranked = { ids: src.ids, label: src.label }
  } else if (resolvers.has(src.kind)) {
    ranked = await resolvers.get(src.kind)!(src, signal)
  }
  if (ranked) {
    label = ranked.label
    rules.push({ field: 'ids', cmp: 'in', value: ranked.ids })
    order = { sql: 'p.id', params: [] }
  } else {
    const s = sourceRule(src)
    label = s.label
    if (s.rule) rules.push(s.rule)
    order = orderBy(spec, s.order, s.manual)
  }
  if (spec.rules) rules.push(spec.rules)
  if (spec.text?.trim()) {
    const parsed = parseSearch(spec.text)
    rules.push(...parsed.rules)
    if (parsed.text) rules.push({ field: 'text', cmp: 'has', value: parsed.text })
  }
  const hiddenSrc = src.kind === 'builtin' && src.key === 'hidden'
  if (!spec.includeHidden && !hiddenSrc) rules.push({ field: 'hidden', cmp: '=', value: false })
  const where = compileRule(and(...rules))
  if (signal.aborted) throw new RpcError('CANCELLED', 'cancelled')
  const rows = core.sql.db
    .prepare(`SELECT p.id, p.taken_local FROM photos p WHERE ${where.sql} ORDER BY ${order.sql}`)
    .raw(true)
    .all(...where.params, ...order.params) as [number, number | null][]

  let ids: Int32Array
  let taken: Float64Array
  let scores: Float32Array | null = null
  if (ranked && !spec.sort) {
    // Keep resolver ranking; drop ids filtered out by SQL.
    const allowed = new Map(rows.map((r) => [r[0], r[1]]))
    const keep: number[] = []
    const keepScores: number[] = []
    ranked.ids.forEach((id, i) => {
      if (allowed.has(id)) {
        keep.push(id)
        keepScores.push(ranked!.scores?.[i] ?? 0)
      }
    })
    ids = Int32Array.from(keep)
    taken = Float64Array.from(keep.map((id) => allowed.get(id) ?? 0))
    scores = ranked.scores ? Float32Array.from(keepScores) : null
  } else {
    ids = new Int32Array(rows.length)
    taken = new Float64Array(rows.length)
    for (let i = 0; i < rows.length; i++) {
      ids[i] = rows[i][0]
      taken[i] = rows[i][1] ?? 0
    }
  }
  const id = reuseId && open.has(reuseId) ? reuseId : randomUUID()
  const base: BaseResult | null =
    src.kind === 'stack' ? null : { ids, taken, scores, collapse: !NO_COLLAPSE[src.kind] && (spec.collapseStacks ?? setting('grid.collapseStacks')) }
  const view: StackView = base ? applyStacks(base) : { ids, taken, scores, heads: new Map(), open: new Set() }
  open.set(id, { id, spec, ...view, base, usedAt: Date.now() })
  evict()
  return { queryId: id, total: view.ids.length, ranked: !!ranked, label }
}

/** Re-apply stack collapse to an open query in place (after inline expand/collapse); returns the new total. */
export function recollapse(queryId: string): number {
  const q = get(queryId)
  if (q.base) Object.assign(q, applyStacks(q.base))
  return q.ids.length
}

/** Stacks with a head tile in an open query. */
export function stacksInQuery(queryId: string): number[] {
  return [...new Set([...get(queryId).heads.values()].map((h) => h.stackId))]
}

/** True when an open query shows one tile per stack. */
export function isCollapsed(queryId: string): boolean {
  return get(queryId).base?.collapse === true
}

function get(queryId: string): OpenQuery {
  const q = open.get(queryId)
  if (!q) throw new RpcError('NOT_FOUND', 'query expired')
  q.usedAt = Date.now()
  return q
}

interface TileRow {
  id: number
  width: number | null
  height: number | null
  rating: number
  color_label: TileDTO['label']
  flag: TileDTO['flag']
  favorite: number
  hidden: number
  media_type: TileDTO['mt']
  format: string
  thumbhash: Buffer | null
  dominant_rgb: number | null
  thumb_rev: number
  has_live: number | null
  duration_ms: number | null
  taken_local: number | null
  name: string | null
  file_status: string | null
  root_status: string | null
  stack_id: number | null
  stack_kind: TileDTO['stackKind'] | null
}

export function tilesFor(ids: number[]): Map<number, TileDTO> {
  const out = new Map<number, TileDTO>()
  if (!ids.length) return out
  const rows = core.sql.db
    .prepare(
      `SELECT p.id, p.width, p.height, p.rating, p.color_label, p.flag, p.favorite, p.hidden, p.media_type, p.format, p.thumbhash,
              p.dominant_rgb, p.thumb_rev, p.duration_ms, p.taken_local, p.has_live, f.name, f.status AS file_status, r.status AS root_status,
              p.stack_id, st.kind AS stack_kind
       FROM photos p
       LEFT JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
       LEFT JOIN folders d ON d.id = f.folder_id
       LEFT JOIN roots r ON r.id = d.root_id
       LEFT JOIN stacks st ON st.id = p.stack_id
       WHERE p.id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(ids)) as TileRow[]
  for (const r of rows)
    out.set(r.id, {
      id: r.id,
      w: r.width,
      h: r.height,
      rating: r.rating,
      label: r.color_label,
      flag: r.flag,
      fav: !!r.favorite,
      hidden: !!r.hidden,
      mt: r.media_type,
      fmt: r.format,
      th: r.thumbhash ? thumbHashToB64(r.thumbhash) : null,
      rgb: r.dominant_rgb,
      tv: r.thumb_rev,
      live: r.has_live === 1,
      off: r.file_status !== 'present' || r.root_status !== 'online',
      dur: r.duration_ms,
      taken: r.taken_local,
      name: r.name ?? '',
      ...(r.stack_id !== null && r.stack_kind ? { stackId: r.stack_id, stackKind: r.stack_kind } : {})
    })
  return out
}

export function windowOf(queryId: string, start: number, count: number): TileDTO[] {
  const q = get(queryId)
  const slice = Array.from(q.ids.subarray(start, Math.min(q.ids.length, start + count)))
  const tiles = tilesFor(slice)
  const out: TileDTO[] = []
  slice.forEach((id, i) => {
    const t = tiles.get(id)
    if (!t) return
    if (q.scores) t.score = q.scores[start + i]
    const head = q.heads.get(id)
    if (head) {
      t.stackHead = true
      t.stackCount = head.count
    }
    if (q.open.has(id)) t.stackOpen = true
    out.push(t)
  })
  return out
}

export function idsOf(queryId: string, start = 0, count?: number): number[] {
  const q = get(queryId)
  return Array.from(q.ids.subarray(start, count === undefined ? undefined : start + count))
}

export function positionOf(queryId: string, photoId: number): number {
  return get(queryId).ids.indexOf(photoId)
}

export function closeQuery(queryId: string): void {
  open.delete(queryId)
}

export function dateBuckets(queryId: string, granularity: 'day' | 'month' | 'year'): DateBucket[] {
  const q = get(queryId)
  const out: DateBucket[] = []
  let cur: DateBucket | null = null
  for (let i = 0; i < q.ids.length; i++) {
    const d = new Date(q.taken[i])
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const key = !q.taken[i]
      ? 'unknown'
      : granularity === 'year'
        ? `${y}`
        : granularity === 'month'
          ? `${y}-${m}`
          : `${y}-${m}-${String(d.getUTCDate()).padStart(2, '0')}`
    if (!cur || cur.key !== key) {
      cur = { key, start: i, count: 0 }
      out.push(cur)
    }
    cur.count++
  }
  return out
}

/** Resolve a selection descriptor to concrete ids (bounded). */
export function resolveSelection(sel: SelectionDTO, limit = 500000): number[] {
  if (sel.all && sel.queryId) {
    const ex = new Set(sel.exclude ?? [])
    const ids = idsOf(sel.queryId).filter((id) => !ex.has(id))
    return ids.slice(0, limit)
  }
  return sel.include.slice(0, limit)
}
