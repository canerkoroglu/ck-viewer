import { randomUUID } from 'node:crypto'
import { RpcError } from '@shared/rpc'
import type { HandlerModule } from '@shared/contract'
import type { AlbumDTO, SelectionTagDTO, SmartAlbumDTO, SuggestionDTO, TagDTO } from '@shared/contract/tags'
import { RuleNodeSchema, and, isLeaf, type RuleNode, type Source } from '@shared/query'
import { parseSearch } from '@shared/search-syntax'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { builtinRule, compileRule } from '../rules-sql'
import { afterUserChange } from '../mutate'
import { pushUndo } from '../undo'
import { setting } from '../settings'
import { notifyChanged } from '../tasks/media-tasks'
import { notifyOrganize } from '../tags-api'
import * as T from '../tags/model'
import * as A from '../tags/albums'
import { importKeywords } from '../tags/keywords'

/** Tags, albums, smart albums, date shift — feature module (handlers + init). */

const db = () => core.sql.db
const plural = (n: number) => (n === 1 ? '1 photo' : `${n.toLocaleString('en-US')} photos`)

/** A user-visible change to photos' tags/dates: bump user_rev (XMP sync), refresh FTS, notify. */
async function touched(ids: number[], kind: 'tags' | 'albums' = 'tags'): Promise<void> {
  if (ids.length) {
    const list = JSON.stringify(ids)
    core.sql.tx(() => {
      core.sql.q('UPDATE photos SET user_rev = user_rev + 1, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))').run(Date.now(), list)
      core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT value FROM json_each(?)').run(list)
    })
    await afterUserChange(ids)
  }
  notifyOrganize(kind)
}

// Tags -------------------------------------------------------------------------------------------

function tagDto(t: T.TagRow): TagDTO {
  return {
    id: t.id,
    parentId: t.parent_id,
    name: t.name,
    path: t.path,
    kind: t.kind,
    color: t.color,
    synonyms: T.parseSynonyms(t.synonyms),
    exportable: !!t.exportable,
    count: t.photo_count
  }
}

function mustTag(id: number): T.TagRow {
  const t = T.getTag(db(), id)
  if (!t) throw new RpcError('NOT_FOUND', 'Tag not found')
  return t
}

/**
 * Structural tag edit with undo: snapshot the affected subtrees, run `op`, re-run it on redo.
 * Photos carrying tags under `changedIds` (default: all snapshot ids) get their sidecars rewritten.
 */
async function structural(label: string, snapIds: number[], op: () => void, changedIds = snapIds): Promise<number[]> {
  const photos = T.photosWithTags(db(), changedIds)
  const snap = T.snapshotTags(db(), snapIds)
  core.sql.tx(op)
  pushUndo({
    label,
    undo: async () => {
      core.sql.tx(() => T.restoreTags(db(), snap))
      await touched(photos)
    },
    redo: async () => {
      core.sql.tx(op)
      await touched(photos)
    }
  })
  await touched(photos)
  return photos
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

async function changePairs(label: string, ids: number[], tagIds: number[], op: () => number): Promise<number> {
  const snap = T.snapshotPairs(db(), ids, tagIds)
  const n = core.sql.tx(op)
  pushUndo({
    label,
    undo: async () => {
      core.sql.tx(() => T.restorePairs(db(), snap))
      await touched(ids)
    },
    redo: async () => {
      core.sql.tx(op)
      await touched(ids)
    }
  })
  await touched(ids)
  return n
}

// Albums -----------------------------------------------------------------------------------------

interface AlbumListRow extends A.AlbumRow {
  count: number
}
const albumDto = (a: AlbumListRow): AlbumDTO => ({
  id: a.id,
  parentId: a.parent_id,
  kind: a.kind,
  name: a.name,
  count: a.count,
  coverPhotoId: a.cover_photo_id,
  position: a.position,
  source: a.source
})
function albumById(id: number): AlbumDTO {
  const a = core.sql.q('SELECT a.*, (SELECT count(*) FROM album_photos ap WHERE ap.album_id = a.id) AS count FROM albums a WHERE a.id = ?').get(id) as
    AlbumListRow | undefined
  if (!a) throw new RpcError('NOT_FOUND', 'Album not found')
  return albumDto(a)
}

/** Album membership/order changed: grids showing albums must re-open their query. */
function albumsChanged(ids: number[] = []): void {
  notifyOrganize('albums')
  if (ids.length) notifyChanged(ids)
  core.emit('query.invalidated', { reason: 'album' })
}

// Smart albums -----------------------------------------------------------------------------------

interface CollectionRow {
  id: number
  uuid: string
  parent_album_id: number | null
  name: string
  rule_json: string
  rule_version: number
  sort_json: string | null
  builtin_key: string | null
  position: number
  created_at: number
  updated_at: number
}

function ruleOf(c: CollectionRow): RuleNode {
  const r = RuleNodeSchema.safeParse(JSON.parse(c.rule_json))
  return r.success ? r.data : { op: 'and', rules: [] }
}

function countRule(rule: RuleNode): number {
  try {
    const w = compileRule(and(rule, { field: 'hidden', cmp: '=', value: false }))
    return (core.sql.db.prepare(`SELECT count(*) AS n FROM photos p WHERE ${w.sql}`).get(...w.params) as { n: number }).n
  } catch {
    return 0
  }
}

const smartDto = (c: CollectionRow, count = true): SmartAlbumDTO => {
  const rule = ruleOf(c)
  return { id: c.id, name: c.name, rule, parentAlbumId: c.parent_album_id, position: c.position, count: count ? countRule(rule) : 0 }
}

function mustSmart(id: number): CollectionRow {
  const c = core.sql.q('SELECT * FROM collections WHERE id = ? AND builtin_key IS NULL').get(id) as CollectionRow | undefined
  if (!c) throw new RpcError('NOT_FOUND', 'Smart album not found')
  return c
}

function checkFolder(parentId: number | null | undefined): void {
  if (parentId === null || parentId === undefined) return
  const a = A.getAlbum(db(), parentId)
  if (!a || a.kind !== 'folder') throw new RpcError('VALIDATION', 'Smart albums can only be placed in album folders')
}

const insertCollection = (c: CollectionRow) =>
  core.sql
    .q(
      `INSERT INTO collections(id, uuid, parent_album_id, name, rule_json, rule_version, sort_json, builtin_key, position, created_at, updated_at)
       VALUES (@id, @uuid, @parent_album_id, @name, @rule_json, @rule_version, @sort_json, @builtin_key, @position, @created_at, @updated_at)`
    )
    .run(c)

function createSmart(name: string, rule: RuleNode, parentAlbumId: number | null): CollectionRow {
  const now = Date.now()
  const pos = (core.sql.q('SELECT max(position) AS m FROM collections').get() as { m: number | null }).m ?? 0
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
      if (row) insertCollection(row)
    })
    albumsChanged()
  }
  pushUndo({ label, undo: () => put(before, after), redo: () => put(after, before) })
}

// Date shift -------------------------------------------------------------------------------------

interface DateRow {
  id: number
  taken_local: number | null
  taken_source: string | null
}

function writeDates(rows: { id: number; taken_local: number | null; taken_source: string | null }[]): void {
  const q = core.sql.q('UPDATE photos SET taken_local = ?, taken_source = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?')
  const now = Date.now()
  core.sql.tx(() => {
    for (const r of rows) q.run(r.taken_local, r.taken_source, now, r.id)
  })
}

// -----------------------------------------------------------------------------------------------

export const handlers: HandlerModule = {
  'tags.list'() {
    return (core.sql.q('SELECT * FROM tags ORDER BY path COLLATE NOCASE').all() as T.TagRow[]).map(tagDto)
  },

  'tags.search'({ text, limit }) {
    const f = text
      .normalize('NFC')
      .toLowerCase()
      .trim()
      .replace(/\s*[/>]\s*/g, '|')
    const n = limit ?? 20
    if (!f) return (core.sql.q('SELECT * FROM tags ORDER BY photo_count DESC, path LIMIT ?').all(n) as T.TagRow[]).map(tagDto)
    const contains = `%${likeEscape(f)}%`
    const prefix = `${likeEscape(f)}%`
    const rows = core.sql
      .q(
        `SELECT * FROM tags WHERE name_fold LIKE @contains ESCAPE '\\' OR lower(path) LIKE @contains ESCAPE '\\' OR lower(synonyms) LIKE @contains ESCAPE '\\'
         ORDER BY (name_fold = @exact) DESC, (name_fold LIKE @prefix ESCAPE '\\') DESC, photo_count DESC, path LIMIT @limit`
      )
      .all({ contains, exact: f, prefix, limit: n }) as T.TagRow[]
    return rows.map(tagDto)
  },

  async 'tags.create'({ name, parentId }) {
    const segs = T.splitPath(name)
    if (!segs.length) throw new RpcError('VALIDATION', 'Tag name is empty')
    const created: number[] = []
    const leaf = core.sql.tx(() => {
      let parent: number | null = parentId ?? null
      if (parent !== null) mustTag(parent)
      for (const s of segs) {
        const existing = T.findChild(db(), parent, s)
        parent = existing ? existing.id : T.createTag(db(), parent, s, 'user')
        if (!existing) created.push(parent)
      }
      return parent!
    })
    if (created.length) {
      let snap: T.TagSnapshot | null = null
      pushUndo({
        label: `Create tag ${segs.join(' › ')}`,
        undo: () => {
          snap = T.snapshotTags(db(), [created[0]])
          core.sql.tx(() => T.deleteTag(db(), created[0]))
          notifyOrganize('tags')
        },
        redo: () => {
          if (snap) core.sql.tx(() => T.restoreTags(db(), snap!))
          notifyOrganize('tags')
        }
      })
    }
    notifyOrganize('tags')
    return tagDto(mustTag(leaf))
  },

  async 'tags.update'({ id, name, color, synonyms, exportable }) {
    const t = mustTag(id)
    const fields = { color: t.color, synonyms: t.synonyms, exportable: t.exportable }
    const nextFields = {
      color: color === undefined ? t.color : color,
      synonyms: synonyms === undefined ? t.synonyms : JSON.stringify([...new Set(synonyms.map((s) => s.normalize('NFC').trim()).filter(Boolean))]),
      exportable: exportable === undefined ? t.exportable : exportable ? 1 : 0
    }
    const setFields = (v: typeof fields) =>
      core.sql.q('UPDATE tags SET color = ?, synonyms = ?, exportable = ? WHERE id = ?').run(v.color, v.synonyms, v.exportable, id)
    const renaming = name !== undefined && T.cleanSegment(name) !== t.name
    const xmpRelevant = renaming || nextFields.exportable !== t.exportable
    const op = () => {
      if (renaming) T.renameTag(db(), id, name!)
      setFields(nextFields)
    }
    if (xmpRelevant) {
      await structural(renaming ? `Rename tag “${t.name}”` : `Edit tag “${t.name}”`, [id], op)
    } else {
      core.sql.tx(op)
      pushUndo({
        label: `Edit tag “${t.name}”`,
        undo: () => {
          setFields(fields)
          notifyOrganize('tags')
        },
        redo: () => {
          setFields(nextFields)
          notifyOrganize('tags')
        }
      })
      notifyOrganize('tags')
    }
    return tagDto(mustTag(id))
  },

  async 'tags.move'({ id, parentId }) {
    const t = mustTag(id)
    await structural(`Move tag “${t.name}”`, [id], () => T.moveTag(db(), id, parentId))
    return tagDto(mustTag(id))
  },

  async 'tags.merge'({ sourceIds, targetId }) {
    const target = mustTag(targetId)
    const sources = sourceIds.filter((s) => s !== targetId)
    for (const s of sources) mustTag(s)
    await structural(
      `Merge ${sources.length === 1 ? 'tag' : `${sources.length} tags`} into “${target.name}”`,
      [...sources, targetId],
      () => {
        for (const s of sources) if (T.getTag(db(), s)) T.mergeTag(db(), s, targetId)
      },
      sources
    )
    return tagDto(mustTag(targetId))
  },

  async 'tags.delete'({ ids }) {
    const existing = ids.filter((i) => T.getTag(db(), i))
    if (!existing.length) return { deleted: 0, photos: 0 }
    const deleted = new Set(existing.flatMap((i) => T.subtreeIds(db(), i))).size
    const names = existing.map((i) => mustTag(i).name)
    const photos = await structural(existing.length === 1 ? `Delete tag “${names[0]}”` : `Delete ${existing.length} tags`, existing, () => {
      for (const i of existing) if (T.getTag(db(), i)) T.deleteTag(db(), i)
    })
    return { deleted, photos: photos.length }
  },

  async 'tags.apply'({ sel, tagIds, paths }) {
    const ids = resolveSelection(sel)
    const all = new Set(tagIds ?? [])
    if (paths?.length) {
      core.sql.tx(() => {
        for (const p of paths) {
          const segs = T.splitPath(p)
          if (segs.length) all.add(T.ensureTagPath(db(), segs, 'user'))
        }
      })
    }
    const tags = [...all]
    for (const t of tags) mustTag(t)
    if (!ids.length || !tags.length) return { count: 0, undoable: false, label: 'Nothing to tag' }
    const label = tags.length === 1 ? `“${mustTag(tags[0]).name}”` : `${tags.length} tags`
    await changePairs(`Tag ${plural(ids.length)}`, ids, tags, () => T.assignTags(db(), ids, tags, 'user'))
    return { count: ids.length, undoable: true, label: `Tagged ${plural(ids.length)} with ${label}` }
  },

  async 'tags.remove'({ sel, tagIds }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return { count: 0, undoable: false, label: 'Nothing selected' }
    const n = await changePairs(`Remove tags from ${plural(ids.length)}`, ids, tagIds, () => T.unassignTags(db(), ids, tagIds))
    const label = tagIds.length === 1 ? `“${mustTag(tagIds[0]).name}”` : `${tagIds.length} tags`
    return { count: n, undoable: true, label: `Removed ${label} from ${plural(n)}` }
  },

  'tags.forSelection'({ sel }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return []
    return core.sql
      .q(
        `SELECT t.id, t.path, t.name, t.color, count(*) AS count FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.status = 'accepted' AND pt.photo_id IN (SELECT value FROM json_each(?)) GROUP BY t.id ORDER BY t.path COLLATE NOCASE`
      )
      .all(JSON.stringify(ids)) as SelectionTagDTO[]
  },

  'tags.suggestions'({ sel }) {
    const ids = resolveSelection(sel, 5000)
    if (!ids.length) return []
    return core.sql
      .q(
        `SELECT pt.photo_id AS photoId, pt.tag_id AS tagId, t.path, t.name, pt.confidence, pt.source, pt.model_id AS modelId
         FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.status = 'suggested' AND pt.photo_id IN (SELECT value FROM json_each(?))
         ORDER BY pt.confidence DESC LIMIT 2000`
      )
      .all(JSON.stringify(ids)) as SuggestionDTO[]
  },

  async 'tags.review'({ sel, action, tagIds, minConfidence }) {
    const ids = resolveSelection(sel)
    const rows = core.sql.tx(() => T.reviewSuggestions(db(), ids, tagIds ?? null, action, minConfidence))
    if (!rows.length) return { count: 0, undoable: false, label: 'No suggestions' }
    const photos = [...new Set(rows.map((r) => r.photo_id))]
    const set = (status: string, from: string) => {
      const q = core.sql.q('UPDATE photo_tags SET status = ? WHERE photo_id = ? AND tag_id = ? AND status = ?')
      core.sql.tx(() => {
        for (const r of rows) q.run(status, r.photo_id, r.tag_id, from)
      })
    }
    const done = action === 'accept' ? 'accepted' : 'rejected'
    const refresh = async () => {
      if (action === 'accept') await touched(photos)
      else {
        notifyChanged(photos)
        notifyOrganize('tags')
      }
    }
    pushUndo({
      label: action === 'accept' ? 'Accept suggestions' : 'Reject suggestions',
      undo: async () => {
        set('suggested', done)
        await refresh()
      },
      redo: async () => {
        set(done, 'suggested')
        await refresh()
      }
    })
    await refresh()
    const what = rows.length === 1 ? '1 suggestion' : `${rows.length} suggestions`
    return { count: rows.length, undoable: true, label: action === 'accept' ? `Accepted ${what}` : `Rejected ${what}` }
  },

  // Albums ---------------------------------------------------------------------------------------

  'albums.list'() {
    return (
      core.sql
        .q('SELECT a.*, (SELECT count(*) FROM album_photos ap WHERE ap.album_id = a.id) AS count FROM albums a ORDER BY a.position, a.name')
        .all() as AlbumListRow[]
    ).map(albumDto)
  },

  async 'albums.create'({ name, kind, parentId, sel }) {
    const photos = sel && kind === 'album' ? resolveSelection(sel) : []
    const id = core.sql.tx(() => {
      const a = A.createAlbum(db(), name, parentId ?? null, kind)
      if (photos.length) A.addToAlbum(db(), a, photos)
      return a
    })
    let snap: A.AlbumSnapshot | null = null
    pushUndo({
      label: `Create ${kind === 'folder' ? 'folder' : 'album'} “${name}”`,
      undo: () => {
        snap = A.snapshotAlbum(db(), id)
        core.sql.tx(() => A.deleteAlbum(db(), id))
        albumsChanged(photos)
      },
      redo: () => {
        if (snap) core.sql.tx(() => A.restoreAlbum(db(), snap!))
        albumsChanged(photos)
      }
    })
    albumsChanged(photos)
    return albumById(id)
  },

  'albums.rename'({ id, name }) {
    const before = albumById(id).name
    core.sql.tx(() => A.renameAlbum(db(), id, name))
    const set = (n: string) => {
      core.sql.tx(() => A.renameAlbum(db(), id, n))
      notifyOrganize('albums')
    }
    pushUndo({ label: `Rename “${before}”`, undo: () => set(before), redo: () => set(name) })
    notifyOrganize('albums')
    return albumById(id)
  },

  'albums.setCover'({ id, photoId }) {
    const a = albumById(id)
    if (a.kind !== 'album') throw new RpcError('VALIDATION', 'Folders have no cover')
    core.sql.q('UPDATE albums SET cover_photo_id = ?, updated_at = ? WHERE id = ?').run(photoId, Date.now(), id)
    notifyOrganize('albums')
  },

  'albums.move'({ id, parentId, beforeId }) {
    const prev = A.getAlbum(db(), id)
    if (!prev) throw new RpcError('NOT_FOUND', 'Album not found')
    core.sql.tx(() => A.moveAlbum(db(), id, parentId, beforeId ?? null))
    const after = A.getAlbum(db(), id)!
    const put = (parent: number | null, position: number) => {
      core.sql.q('UPDATE albums SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?').run(parent, position, Date.now(), id)
      notifyOrganize('albums')
    }
    pushUndo({ label: `Move “${prev.name}”`, undo: () => put(prev.parent_id, prev.position), redo: () => put(after.parent_id, after.position) })
    notifyOrganize('albums')
  },

  async 'albums.delete'({ id }) {
    const a = albumById(id)
    const snap = A.snapshotAlbum(db(), id)
    const photos = [...new Set(snap.photos.map((p) => p.photo_id))]
    core.sql.tx(() => A.deleteAlbum(db(), id))
    pushUndo({
      label: `Delete “${a.name}”`,
      undo: () => {
        core.sql.tx(() => A.restoreAlbum(db(), snap))
        albumsChanged(photos)
      },
      redo: () => {
        core.sql.tx(() => A.deleteAlbum(db(), id))
        albumsChanged(photos)
      }
    })
    albumsChanged(photos)
    return { count: photos.length, undoable: true, label: `Deleted ${a.kind === 'folder' ? 'folder' : 'album'} “${a.name}”` }
  },

  'albums.add'({ albumId, sel }) {
    const ids = resolveSelection(sel)
    const a = albumById(albumId)
    const existing = new Set(A.albumPhotoRows(db(), albumId, ids).map((r) => r.photo_id))
    const added = ids.filter((i) => !existing.has(i))
    const coverBefore = a.coverPhotoId
    core.sql.tx(() => A.addToAlbum(db(), albumId, added))
    pushUndo({
      label: `Add to “${a.name}”`,
      undo: () => {
        core.sql.tx(() => {
          A.removeFromAlbum(db(), albumId, added)
          core.sql.q('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(coverBefore, albumId)
        })
        albumsChanged(added)
      },
      redo: () => {
        core.sql.tx(() => A.addToAlbum(db(), albumId, added))
        albumsChanged(added)
      }
    })
    albumsChanged(added)
    return {
      count: added.length,
      undoable: true,
      label: added.length ? `Added ${plural(added.length)} to “${a.name}”` : `Already in “${a.name}”`
    }
  },

  'albums.removePhotos'({ albumId, sel }) {
    const ids = resolveSelection(sel)
    const a = albumById(albumId)
    const coverBefore = a.coverPhotoId
    const rows = core.sql.tx(() => A.removeFromAlbum(db(), albumId, ids))
    pushUndo({
      label: `Remove from “${a.name}”`,
      undo: () => {
        core.sql.tx(() => {
          A.restoreAlbumPhotos(db(), rows)
          core.sql.q('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(coverBefore, albumId)
        })
        albumsChanged(ids)
      },
      redo: () => {
        core.sql.tx(() => A.removeFromAlbum(db(), albumId, ids))
        albumsChanged(ids)
      }
    })
    albumsChanged(ids)
    return { count: rows.length, undoable: true, label: `Removed ${plural(rows.length)} from “${a.name}”` }
  },

  'albums.reorder'({ albumId, photoIds, beforeId }) {
    const a = albumById(albumId)
    const before = A.albumPhotoRows(db(), albumId, photoIds)
    core.sql.tx(() => A.reorderAlbum(db(), albumId, photoIds, beforeId))
    const after = A.albumPhotoRows(db(), albumId, photoIds)
    const put = (rows: A.AlbumPhotoRow[]) => {
      core.sql.tx(() => A.restoreAlbumPhotos(db(), rows))
      albumsChanged()
    }
    pushUndo({ label: `Reorder “${a.name}”`, undo: () => put(before), redo: () => put(after) })
    albumsChanged()
  },

  // Smart albums ---------------------------------------------------------------------------------

  'smart.list'() {
    return (core.sql.q('SELECT * FROM collections WHERE builtin_key IS NULL ORDER BY position, name').all() as CollectionRow[]).map((c) => smartDto(c))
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
  },

  // Date / time shift ------------------------------------------------------------------------------

  async 'organize.shiftDate'({ sel, deltaMinutes, setLocal }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return { count: 0, undoable: false, label: 'Nothing selected' }
    const prev = core.sql
      .q('SELECT id, taken_local, taken_source FROM photos WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(ids)) as DateRow[]
    const rows = prev.filter((r) => setLocal !== undefined || r.taken_local !== null)
    const next = rows.map((r) => ({
      id: r.id,
      taken_local: setLocal !== undefined ? setLocal : r.taken_local! + deltaMinutes! * 60000,
      taken_source: 'user'
    }))
    writeDates(next)
    const changed = rows.map((r) => r.id)
    pushUndo({
      label: `Adjust date of ${plural(changed.length)}`,
      undo: async () => {
        writeDates(rows)
        await afterUserChange(changed)
      },
      redo: async () => {
        writeDates(next)
        await afterUserChange(changed)
      }
    })
    await afterUserChange(changed)
    let what: string
    if (setLocal !== undefined) what = 'Set date of'
    else {
      const m = Math.abs(deltaMinutes!)
      const parts = [
        Math.floor(m / 1440) && `${Math.floor(m / 1440)}d`,
        Math.floor((m % 1440) / 60) && `${Math.floor((m % 1440) / 60)}h`,
        m % 60 && `${m % 60}m`
      ]
      what = `Shifted ${deltaMinutes! < 0 ? '−' : '+'}${parts.filter(Boolean).join(' ') || '0m'}:`
    }
    return { count: changed.length, undoable: true, label: `${what} ${plural(changed.length)}` }
  }
}

/** XMP/IPTC keywords → tags whenever metadata is (re-)read. Catalog edits not yet synced always win. */
function onMetadata(photoId: number, keywords: string[], hierarchical: string[]): void {
  const p = core.sql.q('SELECT user_rev, xmp_synced_rev FROM photos WHERE id = ?').get(photoId) as { user_rev: number; xmp_synced_rev: number } | undefined
  if (!p) return
  // With sidecar sync the sidecar mirrors the catalog once synced; otherwise only untouched photos import (META-06).
  const clean = p.user_rev === 0 || (setting('metadata.writePolicy') === 'sidecar' && p.xmp_synced_rev >= p.user_rev)
  if (!clean) return
  const r = core.sql.tx(() => importKeywords(db(), photoId, keywords, hierarchical, true))
  if (r.added || r.removed) notifyOrganize('tags')
}

export function init(): void {
  core.hooks.on('metadata.written', ({ photoId, record }) => onMetadata(photoId, record.keywords, record.hierarchical))
}
