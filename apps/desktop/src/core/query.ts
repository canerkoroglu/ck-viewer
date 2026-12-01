import { randomUUID } from 'node:crypto'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { RECENT_VIEWED_MAX, and, type QuerySpec, type RuleNode, type Source } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import type { StackKind, TileDTO, SelectionDTO } from '@shared/types'
import type { DateBucket, QueryOpenResult } from '@shared/contract'
import { core } from './ctx'
import { builtinRule, compileRule } from './rules-sql'
import type { Compiled } from './rules-sql-base'
import { setting } from './settings'
import { assertHiddenOpen, hiddenOpen } from './privacy'
import { expandedStacks, membership } from './stacks/store'
import { collapseStacks } from './stacks/collapse'
import { tilesFor } from './tiles'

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

interface SmartAlbumRow {
  rule_json: string
  name: string
}
interface StackSourceRow {
  kind: StackKind
  cover_photo_id: number | null
}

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
      if (src.key === 'recent_viewed') {
        // Capped at the last RECENT_VIEWED_MAX views even if pruning (photo.markViewed) has not run yet.
        const ids = core.sql.col('SELECT id FROM photos WHERE last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC, id DESC LIMIT ?', RECENT_VIEWED_MAX)
        return { rule: { field: 'ids', cmp: 'in', value: ids }, order: 'p.last_viewed_at DESC, p.id DESC' }
      }
      return {
        rule: builtinRule(src.key),
        order: src.key === 'recent_imported' ? 'p.imported_at DESC, p.id DESC' : undefined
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
      const row = core.sql.get<SmartAlbumRow>('SELECT rule_json, name FROM collections WHERE id = ?', src.id)
      if (!row) throw new RpcError('NOT_FOUND', t('core.smart.notFound'))
      // rule_json holds RuleNodeSchema-validated rules (collections RPCs/restore); compileRule rejects unknown fields.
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
      const s = core.sql.get<StackSourceRow>('SELECT kind, cover_photo_id FROM stacks WHERE id = ?', src.id)
      if (!s) throw new RpcError('NOT_FOUND', t('core.stacks.notFound'))
      const ids = core.sql.col('SELECT id FROM photos WHERE stack_id = ?', src.id)
      const cover = s.cover_photo_id === null ? null : Math.trunc(Number(s.cover_photo_id))
      return {
        rule: { field: 'ids', cmp: 'in', value: ids },
        // cover is an integer read from the catalog, safe to inline
        order: `${cover === null ? '' : `CASE WHEN p.id = ${cover} THEN 0 ELSE 1 END, `}p.taken_local ASC, p.id ASC`,
        label: t('core.stacks.sourceLabel', { kind: t(`core.stacks.kinds.${s.kind}`), photos: t('common.photos', { count: ids.length }) })
      }
    }
    default: {
      const c = compilers.get(src.kind)
      if (!c) throw new RpcError('VALIDATION', t('core.catalog.sourceUnavailable', { kind: src.kind }))
      const r = c(src)
      return { rule: r.rule ?? null, order: r.order, label: r.label }
    }
  }
}

/** Viewer opened a photo: stamp it and forget views beyond the newest RECENT_VIEWED_MAX (BRW-11). */
export function recordView(photoId: number, now = Date.now()): void {
  core.sql.tx(() => {
    core.sql.q('UPDATE photos SET last_viewed_at = ? WHERE id = ?').run(now, photoId)
    core.sql
      .q(
        `UPDATE photos SET last_viewed_at = NULL WHERE id IN
          (SELECT id FROM photos WHERE last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC, id DESC LIMIT -1 OFFSET ?)`
      )
      .run(RECENT_VIEWED_MAX)
  })
}

/** Years collection (COL-04): photos per year taken (local time), newest first; undated and hidden photos excluded. */
export function yearCounts(): { year: number; count: number }[] {
  return core.sql.all<{ year: number; count: number }>(
    `SELECT CAST(strftime('%Y', taken_local / 1000, 'unixepoch') AS INTEGER) AS year, count(*) AS count
     FROM photos WHERE hidden = 0 AND taken_local IS NOT NULL GROUP BY year ORDER BY year DESC`
  )
}

/** Sort expression with photos lacking a value last in both directions, then a stable tie-break. */
const valueSort = (expr: string, dir: string): string => `(${expr}) IS NULL, ${expr} ${dir}, p.taken_local DESC, p.id DESC`
const META_SORT = (col: string) => `(SELECT m.${col} FROM photo_metadata m WHERE m.photo_id = p.id)`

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
    case 'pixels':
      // Unknown dimensions (0) sort last.
      return { sql: `(coalesce(p.width, 0) * coalesce(p.height, 0)) = 0, (coalesce(p.width, 0) * coalesce(p.height, 0)) ${dir}, p.id ${dir}`, params: [] }
    case 'label':
      return {
        sql: valueSort(`CASE p.color_label WHEN 'red' THEN 1 WHEN 'yellow' THEN 2 WHEN 'green' THEN 3 WHEN 'blue' THEN 4 WHEN 'purple' THEN 5 END`, dir),
        params: []
      }
    case 'flag':
      // Descending: picks, unflagged, rejects.
      return { sql: `CASE p.flag WHEN 'pick' THEN 2 WHEN 'reject' THEN 0 ELSE 1 END ${dir}, p.taken_local DESC, p.id DESC`, params: [] }
    case 'type':
      return { sql: `p.format ${dir}, p.media_type ${dir}, p.taken_local DESC, p.id DESC`, params: [] }
    case 'camera':
      return {
        sql: valueSort(
          `(SELECT nullif(lower(trim(coalesce(m.camera_make, '') || ' ' || coalesce(m.camera_model, ''))), '') FROM photo_metadata m WHERE m.photo_id = p.id)`,
          dir
        ),
        params: []
      }
    case 'lens':
      return { sql: valueSort(`(SELECT nullif(lower(trim(m.lens_model)), '') FROM photo_metadata m WHERE m.photo_id = p.id)`, dir), params: [] }
    case 'iso':
      return { sql: valueSort(META_SORT('iso'), dir), params: [] }
    case 'aperture':
      return { sql: valueSort(META_SORT('f_number'), dir), params: [] }
    case 'shutter':
      return { sql: valueSort(META_SORT('exposure_s'), dir), params: [] }
    case 'focal':
      return { sql: valueSort(`coalesce(${META_SORT('focal_35mm')}, ${META_SORT('focal_mm')})`, dir), params: [] }
    case 'folder':
      return {
        sql: `(SELECT printf('%010d/', d.root_id) || d.rel_path FROM files f JOIN folders d ON d.id = f.folder_id WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) ${dir},
          (SELECT f.name_fold FROM files f WHERE f.photo_id = p.id AND f.role = 'primary' LIMIT 1) ${dir}, p.id ${dir}`,
        params: []
      }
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
  if (hiddenSrc) assertHiddenOpen()
  // A locked Hidden collection also keeps hidden photos out of includeHidden queries and `hidden:yes` rules.
  if ((!spec.includeHidden && !hiddenSrc) || !hiddenOpen()) rules.push({ field: 'hidden', cmp: '=', value: false })
  const where = compileRule(and(...rules))
  if (signal.aborted) throw new RpcError('CANCELLED', 'cancelled')
  const rows = core.sql.db
    .prepare<unknown[], [number, number | null]>(`SELECT p.id, p.taken_local FROM photos p WHERE ${where.sql} ORDER BY ${order.sql}`)
    .raw(true)
    .all(...where.params, ...order.params)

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
  return { queryId: id, total: view.ids.length, photos: ids.length, ranked: !!ranked, label }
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
  if (!q) throw new RpcError('NOT_FOUND', t('core.catalog.queryExpired'))
  q.usedAt = Date.now()
  return q
}

export function windowOf(queryId: string, start: number, count: number): TileDTO[] {
  const q = get(queryId)
  const slice = Array.from(q.ids.subarray(start, Math.min(q.ids.length, start + count)))
  const tiles = tilesFor(slice)
  const out: TileDTO[] = []
  slice.forEach((id, i) => {
    const tile = tiles.get(id)
    if (!tile) return
    if (q.scores) tile.score = q.scores[start + i]
    const head = q.heads.get(id)
    if (head) {
      tile.stackHead = true
      tile.stackCount = head.count
    }
    if (q.open.has(id)) tile.stackOpen = true
    out.push(tile)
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
