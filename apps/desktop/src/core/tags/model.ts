import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { chunks, fold } from '../util'

/**
 * Hierarchical tag model (TAG-01/03): `path` joins names with '|', `tag_closure` holds every
 * (ancestor, descendant, depth) pair including the depth-0 self row. All functions take the
 * connection explicitly (unit-testable on an in-memory catalog) and must run inside a transaction
 * when they perform several writes.
 */

export const SEP = '|'
export type TagKind = 'user' | 'category' | 'ai_vocab' | 'imported'

export interface TagRow {
  id: number
  uuid: string
  parent_id: number | null
  name: string
  name_fold: string
  path: string
  kind: TagKind
  color: string | null
  synonyms: string
  exportable: number
  photo_count: number
  created_at: number
}

/** Normalise one path segment: NFC, collapsed whitespace, no separator characters. */
export function cleanSegment(s: string): string {
  return s.normalize('NFC').replace(/[|]/g, '/').replace(/\s+/g, ' ').trim().slice(0, 200)
}

/** Split a user-typed path ('A|B|C', 'A > B', or 'A/B' when slashes are explicit) into segments. */
export function splitPath(input: string, slashIsSeparator = false): string[] {
  const re = slashIsSeparator ? /\s*(?:\||>|\/)\s*/ : /\s*(?:\||>)\s*/
  return input.split(re).map(cleanSegment).filter(Boolean)
}

export function getTag(db: Database, id: number): TagRow | undefined {
  return db.prepare<unknown[], TagRow>('SELECT * FROM tags WHERE id = ?').get(id)
}

function mustTag(db: Database, id: number): TagRow {
  const tag = getTag(db, id)
  if (!tag) throw new RpcError('NOT_FOUND', t('core.tags.idNotFound', { id }))
  return tag
}

export function findChild(db: Database, parentId: number | null, name: string): TagRow | undefined {
  return db.prepare<unknown[], TagRow>('SELECT * FROM tags WHERE ifnull(parent_id, 0) = ? AND name_fold = ?').get(parentId ?? 0, fold(cleanSegment(name)))
}

/** Ids of the tag and all its descendants. */
export function subtreeIds(db: Database, id: number): number[] {
  return db.prepare<unknown[], number>('SELECT descendant_id AS id FROM tag_closure WHERE ancestor_id = ? ORDER BY depth').pluck().all(id)
}

export function isDescendant(db: Database, candidate: number, ancestor: number): boolean {
  return !!db.prepare('SELECT 1 FROM tag_closure WHERE ancestor_id = ? AND descendant_id = ?').get(ancestor, candidate)
}

/** Create a child tag (or return the existing sibling with the same folded name). */
export function createTag(db: Database, parentId: number | null, rawName: string, kind: TagKind = 'user'): number {
  const name = cleanSegment(rawName)
  if (!name) throw new RpcError('VALIDATION', t('core.tags.nameEmpty'))
  const existing = findChild(db, parentId, name)
  if (existing) return existing.id
  const parent = parentId === null ? null : mustTag(db, parentId)
  const path = parent ? `${parent.path}${SEP}${name}` : name
  const id = Number(
    db
      .prepare('INSERT INTO tags(uuid, parent_id, name, name_fold, path, kind, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(randomUUID(), parentId, name, fold(name), path, kind, Date.now()).lastInsertRowid
  )
  db.prepare(
    `INSERT INTO tag_closure(ancestor_id, descendant_id, depth)
     SELECT ancestor_id, ?, depth + 1 FROM tag_closure WHERE descendant_id = ?
     UNION ALL SELECT ?, ?, 0`
  ).run(id, parentId ?? -1, id, id)
  return id
}

/** Find-or-create every segment of a hierarchical path; returns the leaf id. Existing tags keep their kind. */
export function ensureTagPath(db: Database, segments: string[], kind: TagKind = 'user'): number {
  const segs = segments.map(cleanSegment).filter(Boolean)
  if (!segs.length) throw new RpcError('VALIDATION', t('core.tags.pathEmpty'))
  let parent: number | null = null
  for (const s of segs) parent = createTag(db, parent, s, kind)
  return parent!
}

/** Recompute `path` for a tag and its descendants (after rename/reparent). */
export function refreshPaths(db: Database, id: number): void {
  const rows = db
    .prepare<unknown[], { id: number; parent_id: number | null; name: string }>(
      `SELECT t.id, t.parent_id, t.name FROM tag_closure c JOIN tags t ON t.id = c.descendant_id
       WHERE c.ancestor_id = ? ORDER BY c.depth`
    )
    .all(id)
  const paths = new Map<number, string>()
  const root = rows[0]
  if (!root) return
  const parentPath = root.parent_id === null ? null : db.prepare<unknown[], string>('SELECT path FROM tags WHERE id = ?').pluck().get(root.parent_id)
  const up = db.prepare('UPDATE tags SET path = ? WHERE id = ?')
  for (const r of rows) {
    const base = r.id === root.id ? parentPath : r.parent_id !== null ? paths.get(r.parent_id) : null
    const path = base ? `${base}${SEP}${r.name}` : r.name
    paths.set(r.id, path)
    up.run(path, r.id)
  }
}

export function renameTag(db: Database, id: number, rawName: string): void {
  const tag = mustTag(db, id)
  const name = cleanSegment(rawName)
  if (!name) throw new RpcError('VALIDATION', t('core.tags.nameEmpty'))
  const clash = findChild(db, tag.parent_id, name)
  if (clash && clash.id !== id) throw new RpcError('CONFLICT', t('core.tags.existsHere', { name: clash.name }))
  db.prepare('UPDATE tags SET name = ?, name_fold = ? WHERE id = ?').run(name, fold(name), id)
  refreshPaths(db, id)
}

/** Reparent a tag (null = top level). Rejects cycles and sibling-name clashes. */
export function moveTag(db: Database, id: number, newParentId: number | null): void {
  const tag = mustTag(db, id)
  if (tag.parent_id === newParentId) return
  if (newParentId !== null) {
    mustTag(db, newParentId)
    if (isDescendant(db, newParentId, id)) throw new RpcError('VALIDATION', t('core.tags.moveIntoSelf'))
  }
  const clash = findChild(db, newParentId, tag.name)
  if (clash && clash.id !== id) throw new RpcError('CONFLICT', t('core.tags.existsThere', { name: clash.name }))
  // Detach the subtree from its old ancestors, then attach it under the new parent's ancestors.
  db.prepare(
    `DELETE FROM tag_closure
     WHERE descendant_id IN (SELECT descendant_id FROM tag_closure WHERE ancestor_id = ?)
       AND ancestor_id NOT IN (SELECT descendant_id FROM tag_closure WHERE ancestor_id = ?)`
  ).run(id, id)
  if (newParentId !== null) {
    db.prepare(
      `INSERT INTO tag_closure(ancestor_id, descendant_id, depth)
       SELECT a.ancestor_id, d.descendant_id, a.depth + d.depth + 1
       FROM tag_closure a, tag_closure d WHERE a.descendant_id = ? AND d.ancestor_id = ?`
    ).run(newParentId, id)
  }
  db.prepare('UPDATE tags SET parent_id = ? WHERE id = ?').run(newParentId, id)
  refreshPaths(db, id)
}

/** Synonyms JSON column → strings; malformed JSON (hand-edited / legacy catalogs) reads as no synonyms. */
export function parseSynonyms(s: string): string[] {
  try {
    const v: unknown = JSON.parse(s)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    // (a) bad JSON in a user-editable column: documented fallback to an empty list.
    return []
  }
}

/**
 * Merge `sourceId` into `targetId`: photo assignments move (accepted wins), children are reparented
 * (recursively merged on name clashes), the source name + synonyms become target synonyms, source is deleted.
 */
export function mergeTag(db: Database, sourceId: number, targetId: number): void {
  if (sourceId === targetId) return
  const src = mustTag(db, sourceId)
  const dst = mustTag(db, targetId)
  if (isDescendant(db, targetId, sourceId)) throw new RpcError('VALIDATION', t('core.tags.mergeIntoChild'))
  db.prepare(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at)
     SELECT photo_id, ?, status, source, confidence, model_id, created_at FROM photo_tags WHERE tag_id = ?
     ON CONFLICT(photo_id, tag_id) DO UPDATE SET
       source = CASE WHEN photo_tags.status <> 'accepted' AND excluded.status = 'accepted' THEN excluded.source ELSE photo_tags.source END,
       confidence = CASE WHEN photo_tags.status <> 'accepted' AND excluded.status = 'accepted' THEN excluded.confidence ELSE photo_tags.confidence END,
       status = CASE WHEN photo_tags.status = 'accepted' OR excluded.status = 'accepted' THEN 'accepted' ELSE photo_tags.status END`
  ).run(targetId, sourceId)
  const children = db.prepare<unknown[], { id: number; name: string }>('SELECT id, name FROM tags WHERE parent_id = ?').all(sourceId)
  for (const c of children) {
    const clash = findChild(db, targetId, c.name)
    if (clash) mergeTag(db, c.id, clash.id)
    else moveTag(db, c.id, targetId)
  }
  const syn = new Map<string, string>()
  for (const s of [...parseSynonyms(dst.synonyms), src.name, ...parseSynonyms(src.synonyms)]) {
    if (fold(s) !== dst.name_fold && !syn.has(fold(s))) syn.set(fold(s), s)
  }
  db.prepare('UPDATE tags SET synonyms = ?, color = coalesce(color, ?) WHERE id = ?').run(JSON.stringify([...syn.values()]), src.color, targetId)
  db.prepare('DELETE FROM tags WHERE id = ?').run(sourceId)
}

/** Delete tags with their subtrees (photo assignments and closure rows cascade). */
export function deleteTag(db: Database, id: number): void {
  const ids = subtreeIds(db, id)
  // Children first keeps the cascade shallow and avoids relying on recursive FK cascades.
  const del = db.prepare('DELETE FROM tags WHERE id = ?')
  for (const tagId of ids.reverse()) del.run(tagId)
}

/** Photos that carry (accepted) any tag in the given tags' subtrees. */
export function photosWithTags(db: Database, tagIds: number[]): number[] {
  if (!tagIds.length) return []
  return db
    .prepare<unknown[], number>(
      `SELECT DISTINCT pt.photo_id AS id FROM photo_tags pt
       WHERE pt.status = 'accepted' AND pt.tag_id IN (SELECT descendant_id FROM tag_closure WHERE ancestor_id IN (SELECT value FROM json_each(?)))`
    )
    .pluck()
    .all(JSON.stringify(tagIds))
}

// ---------------------------------------------------------------------------------------------
// Snapshots for undo of structural edits (rename / move / merge / delete).

interface PhotoTagRow {
  photo_id: number
  tag_id: number
  status: string
  source: string
  confidence: number | null
  model_id: string | null
  created_at: number
}
interface ClosureRow {
  ancestor_id: number
  descendant_id: number
  depth: number
}
export interface TagSnapshot {
  tags: (TagRow & { depth: number })[]
  closure: ClosureRow[]
  photoTags: PhotoTagRow[]
}

/** Capture the full subtrees of `ids` (tags, closure rows, photo assignments). */
export function snapshotTags(db: Database, ids: number[]): TagSnapshot {
  const all = new Set<number>()
  for (const id of ids) for (const d of subtreeIds(db, id)) all.add(d)
  const list = JSON.stringify([...all])
  const tags = db
    .prepare<unknown[], TagRow & { depth: number }>(
      `SELECT t.*, (SELECT max(depth) FROM tag_closure c WHERE c.descendant_id = t.id) AS depth
       FROM tags t WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY depth`
    )
    .all(list)
  const closure = db.prepare<unknown[], ClosureRow>('SELECT * FROM tag_closure WHERE descendant_id IN (SELECT value FROM json_each(?))').all(list)
  const photoTags = db.prepare<unknown[], PhotoTagRow>('SELECT * FROM photo_tags WHERE tag_id IN (SELECT value FROM json_each(?))').all(list)
  return { tags, closure, photoTags }
}

/** Restore a snapshot taken before a structural edit (tags reinserted with their original ids). */
export function restoreTags(db: Database, snap: TagSnapshot): void {
  const ids = JSON.stringify(snap.tags.map((tag) => tag.id))
  // Free sibling names first so swapped names can be restored without hitting the unique index.
  db.prepare(`UPDATE tags SET name_fold = name_fold || char(1) || id WHERE id IN (SELECT value FROM json_each(?))`).run(ids)
  const upd = db.prepare('UPDATE tags SET parent_id = ?, name = ?, name_fold = ?, path = ?, kind = ?, color = ?, synonyms = ?, exportable = ? WHERE id = ?')
  const ins = db.prepare(
    `INSERT INTO tags(id, uuid, parent_id, name, name_fold, path, kind, color, synonyms, exportable, photo_count, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,0,?)`
  )
  for (const tag of snap.tags) {
    const r = upd.run(tag.parent_id, tag.name, tag.name_fold, tag.path, tag.kind, tag.color, tag.synonyms, tag.exportable, tag.id)
    if (!r.changes)
      ins.run(tag.id, tag.uuid, tag.parent_id, tag.name, tag.name_fold, tag.path, tag.kind, tag.color, tag.synonyms, tag.exportable, tag.created_at)
  }
  db.prepare('DELETE FROM tag_closure WHERE descendant_id IN (SELECT value FROM json_each(?))').run(ids)
  const insC = db.prepare('INSERT OR IGNORE INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (?,?,?)')
  for (const c of snap.closure) insC.run(c.ancestor_id, c.descendant_id, c.depth)
  db.prepare('DELETE FROM photo_tags WHERE tag_id IN (SELECT value FROM json_each(?))').run(ids)
  const insP = db.prepare('INSERT OR REPLACE INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?,?,?,?,?,?)')
  for (const p of snap.photoTags) insP.run(p.photo_id, p.tag_id, p.status, p.source, p.confidence, p.model_id, p.created_at)
  recountTags(
    db,
    snap.tags.map((tag) => tag.id)
  )
}

export function recountTags(db: Database, ids: number[]): void {
  db.prepare(
    `UPDATE tags SET photo_count = (SELECT count(*) FROM photo_tags pt WHERE pt.tag_id = tags.id AND pt.status = 'accepted')
     WHERE id IN (SELECT value FROM json_each(?))`
  ).run(JSON.stringify(ids))
}

// ---------------------------------------------------------------------------------------------
// Photo assignments.

export type AssignSource = 'user' | 'xmp' | 'iptc' | 'import'

/** Previous state of (photo, tag) pairs, for undo of apply/remove. `null` = no row existed. */
export type PairSnapshot = { photo_id: number; tag_id: number; row: PhotoTagRow | null }[]

export function snapshotPairs(db: Database, photoIds: number[], tagIds: number[]): PairSnapshot {
  const out: PairSnapshot = []
  const get = db.prepare<unknown[], PhotoTagRow>('SELECT * FROM photo_tags WHERE tag_id = ? AND photo_id IN (SELECT value FROM json_each(?))')
  for (const tagId of tagIds) {
    for (const chunk of chunks(photoIds, 5000)) {
      const rows = new Map(get.all(tagId, JSON.stringify(chunk)).map((r) => [r.photo_id, r]))
      for (const p of chunk) out.push({ photo_id: p, tag_id: tagId, row: rows.get(p) ?? null })
    }
  }
  return out
}

export function restorePairs(db: Database, snap: PairSnapshot): void {
  const del = db.prepare('DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ?')
  const ins = db.prepare('INSERT OR REPLACE INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?,?,?,?,?,?)')
  for (const s of snap) {
    if (!s.row) del.run(s.photo_id, s.tag_id)
    else ins.run(s.row.photo_id, s.row.tag_id, s.row.status, s.row.source, s.row.confidence, s.row.model_id, s.row.created_at)
  }
}

/**
 * Accept tags on photos. Existing accepted rows are untouched; suggested/rejected rows become accepted
 * with the given source. Returns the number of (photo, tag) pairs that changed.
 */
export function assignTags(db: Database, photoIds: number[], tagIds: number[], source: AssignSource): number {
  const q = db.prepare(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', ?, ?)
     ON CONFLICT(photo_id, tag_id) DO UPDATE SET status = 'accepted', source = excluded.source, confidence = NULL
     WHERE photo_tags.status <> 'accepted'`
  )
  const now = Date.now()
  let n = 0
  for (const tagId of new Set(tagIds)) for (const p of new Set(photoIds)) n += q.run(p, tagId, source, now).changes
  return n
}

/** Remove accepted tags from photos. AI-sourced rows become 'rejected' so they are not suggested again. */
export function unassignTags(db: Database, photoIds: number[], tagIds: number[]): number {
  const del = db.prepare(`DELETE FROM photo_tags WHERE photo_id = ? AND tag_id = ? AND status = 'accepted' AND source NOT LIKE 'ai_%'`)
  const rej = db.prepare(`UPDATE photo_tags SET status = 'rejected' WHERE photo_id = ? AND tag_id = ? AND status = 'accepted' AND source LIKE 'ai_%'`)
  let n = 0
  for (const tagId of new Set(tagIds))
    for (const p of new Set(photoIds)) {
      n += del.run(p, tagId).changes
      n += rej.run(p, tagId).changes
    }
  return n
}

/** A (photo, tag) assignment key. */
export interface PhotoTagPair {
  photo_id: number
  tag_id: number
}

/** Accept or reject AI suggestions (status 'suggested'); optional confidence floor for "accept all ≥ x". */
export function reviewSuggestions(
  db: Database,
  photoIds: number[],
  tagIds: number[] | null,
  action: 'accept' | 'reject',
  minConfidence?: number
): PhotoTagPair[] {
  const rows = db
    .prepare<unknown[], PhotoTagPair>(
      `SELECT photo_id, tag_id FROM photo_tags WHERE status = 'suggested' AND photo_id IN (SELECT value FROM json_each(?))
       ${tagIds ? 'AND tag_id IN (SELECT value FROM json_each(?))' : ''} ${minConfidence !== undefined ? 'AND coalesce(confidence, 0) >= ?' : ''}`
    )
    .all(JSON.stringify(photoIds), ...(tagIds ? [JSON.stringify(tagIds)] : []), ...(minConfidence !== undefined ? [minConfidence] : []))
  const up = db.prepare(`UPDATE photo_tags SET status = ? WHERE photo_id = ? AND tag_id = ? AND status = 'suggested'`)
  for (const r of rows) up.run(action === 'accept' ? 'accepted' : 'rejected', r.photo_id, r.tag_id)
  return rows
}
