import { randomUUID } from 'node:crypto'
import { RpcError } from '@shared/rpc'
import type { HandlerModule } from '@shared/contract'
import type { SmartAlbumDTO } from '@shared/contract/tags'
import { RuleNodeSchema, and, isLeaf, type RuleNode, type Source } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import { showRule } from '@shared/event-details'
import { log } from '../../node/log'
import { core } from '../ctx'
import { builtinRule, compileRule } from '../rules-sql'
import { pushUndo } from '../undo'
import * as A from './albums'
import { insertCollections, type CollectionRow } from './collections'
import { albumsChanged } from './changes'

/** `smart.*` RPC handlers: user smart albums (rule-based collections), all undoable. */

function ruleOf(c: CollectionRow): RuleNode {
  const r = RuleNodeSchema.safeParse(JSON.parse(c.rule_json))
  return r.success ? r.data : { op: 'and', rules: [] }
}

function countRule(rule: RuleNode): number {
  try {
    const w = compileRule(and(rule, { field: 'hidden', cmp: '=', value: false }))
    // Built per rule: uncached on purpose (see Sql class doc).
    return (
      core.sql.db
        .prepare<unknown[], number>(`SELECT count(*) AS n FROM photos p WHERE ${w.sql}`)
        .pluck()
        .get(...w.params) ?? 0
    )
  } catch (err) {
    // (a) rules saved by an older version may use comparisons compileRule no longer supports: count as 0.
    // (b) anything else (SQL errors) is unexpected; the list still renders with 0.
    if (!(err instanceof RpcError && err.code === 'VALIDATION')) log.warn('smart album count failed', { rule, err: String(err) })
    return 0
  }
}

const smartDto = (c: CollectionRow, count = true): SmartAlbumDTO => {
  const rule = ruleOf(c)
  return { id: c.id, name: c.name, rule, parentAlbumId: c.parent_album_id, position: c.position, count: count ? countRule(rule) : 0 }
}

function mustSmart(id: number): CollectionRow {
  const c = core.sql.get<CollectionRow>('SELECT * FROM collections WHERE id = ? AND builtin_key IS NULL', id)
  if (!c) throw new RpcError('NOT_FOUND', 'Smart album not found')
  return c
}

function checkFolder(parentId: number | null | undefined): void {
  if (parentId === null || parentId === undefined) return
  const a = A.getAlbum(core.sql.db, parentId)
  if (!a || a.kind !== 'folder') throw new RpcError('VALIDATION', 'Smart albums can only be placed in album folders')
}

function createSmart(name: string, rule: RuleNode, parentAlbumId: number | null): CollectionRow {
  const now = Date.now()
  const pos = core.sql.val<number | null>('SELECT max(position) AS m FROM collections') ?? 0
  const id = Number(
    core.sql
      .q(`INSERT INTO collections(uuid, parent_album_id, name, rule_json, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(randomUUID(), parentAlbumId, name.trim(), JSON.stringify(rule), pos + 1, now, now).lastInsertRowid
  )
  return mustSmart(id)
}

/** Rule equivalent of a grid source (mirrors core/query.ts sources); ranked/derived sources cannot be saved. */
function sourceAsRule(src: Source): { rule: RuleNode | null; note: string | null } {
  switch (src.kind) {
    case 'builtin':
      return { rule: builtinRule(src.key), note: null }
    case 'folder':
      return { rule: { field: 'folder', cmp: src.recursive ? 'in' : 'has_exact', value: src.id }, note: null }
    case 'root':
      return { rule: { field: 'root', cmp: '=', value: src.id }, note: null }
    case 'album':
      return { rule: { field: 'album', cmp: 'in', value: [src.id] }, note: null }
    case 'smart':
      return { rule: ruleOf(mustSmart(src.id)), note: null }
    case 'tag':
      return { rule: { field: 'tag', cmp: 'has', value: [src.id] }, note: null }
    case 'person':
      return { rule: { field: 'person', cmp: 'has', value: [src.id] }, note: null }
    case 'place': {
      const rules: RuleNode[] = [{ field: 'country', cmp: '=', value: src.cc }]
      if (src.admin1) rules.push({ field: 'admin1', cmp: '=', value: src.admin1 })
      if (src.city) rules.push({ field: 'city', cmp: '=', value: src.city })
      return { rule: and(...rules), note: null }
    }
    case 'event':
      return { rule: { field: 'event', cmp: '=', value: src.id }, note: null }
    case 'year':
      return {
        rule: src.month ? { field: 'taken', cmp: 'month', value: `${src.year}-${src.month}` } : { field: 'taken', cmp: 'year', value: src.year },
        note: null
      }
    case 'bbox':
      return { rule: { field: 'bbox', cmp: 'in', value: [src.minLat, src.minLon, src.maxLat, src.maxLon] }, note: null }
    case 'label': {
      // By name: the rule editor shows and edits custom labels as text.
      const name = core.sql.val<string>('SELECT name FROM custom_labels WHERE id = ?', src.id)
      return { rule: { field: 'custom_label', cmp: 'has', value: [name ?? src.id] }, note: null }
    }
    case 'show':
      return { rule: showRule(src), note: null }
    default:
      return {
        rule: null,
        note: 'The current view (similar / semantic / cluster / duplicate group / selection) cannot be expressed as rules; only filters and search terms were kept.'
      }
  }
}

function smartUndo(label: string, before: CollectionRow | null, after: CollectionRow | null): void {
  const put = (row: CollectionRow | null, other: CollectionRow | null) => {
    core.sql.tx(() => {
      const id = row?.id ?? other!.id
      core.sql.q('DELETE FROM collections WHERE id = ?').run(id)
      if (row) insertCollections(core.sql.db, [row])
    })
    albumsChanged()
  }
  pushUndo({ label, undo: () => put(before, after), redo: () => put(after, before) })
}

export const smartHandlers: HandlerModule = {
  'smart.list'() {
    return core.sql.all<CollectionRow>('SELECT * FROM collections WHERE builtin_key IS NULL ORDER BY position, name').map((c) => smartDto(c))
  },

  'smart.get'({ id }) {
    return smartDto(mustSmart(id))
  },

  'smart.save'({ id, name, rule, parentAlbumId }) {
    compileRule(rule) // throws VALIDATION for unsupported field/comparison combinations
    checkFolder(parentAlbumId)
    if (id === undefined) {
      const row = core.sql.tx(() => createSmart(name, rule, parentAlbumId ?? null))
      smartUndo(`Create smart album “${name}”`, null, row)
      albumsChanged()
      return smartDto(row)
    }
    const before = mustSmart(id)
    core.sql
      .q('UPDATE collections SET name = ?, rule_json = ?, parent_album_id = ?, updated_at = ? WHERE id = ?')
      .run(name.trim(), JSON.stringify(rule), parentAlbumId === undefined ? before.parent_album_id : parentAlbumId, Date.now(), id)
    const after = mustSmart(id)
    smartUndo(`Edit smart album “${before.name}”`, before, after)
    albumsChanged()
    return smartDto(after)
  },

  'smart.duplicate'({ id }) {
    const src = mustSmart(id)
    const row = core.sql.tx(() => createSmart(`${src.name} copy`, ruleOf(src), src.parent_album_id))
    smartUndo(`Duplicate “${src.name}”`, null, row)
    albumsChanged()
    return smartDto(row)
  },

  'smart.delete'({ id }) {
    const before = mustSmart(id)
    core.sql.q('DELETE FROM collections WHERE id = ?').run(id)
    smartUndo(`Delete smart album “${before.name}”`, before, null)
    albumsChanged()
    return { count: 1, undoable: true, label: `Deleted smart album “${before.name}”` }
  },

  'smart.fromQuery'({ spec }) {
    const rules: RuleNode[] = []
    const src = sourceAsRule(spec.source)
    if (src.rule) rules.push(src.rule)
    if (spec.rules) rules.push(spec.rules)
    if (spec.text?.trim()) {
      const parsed = parseSearch(spec.text)
      rules.push(...parsed.rules)
      if (parsed.text) rules.push({ field: 'text', cmp: 'has', value: parsed.text })
    }
    // The editor's root is always a group.
    const only = rules.length === 1 ? rules[0] : null
    const rule: RuleNode = only && !isLeaf(only) && only.op !== 'not' ? only : and(...rules)
    return { rule, note: src.note }
  }
}
