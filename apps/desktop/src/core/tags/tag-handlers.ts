import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type { SelectionTagDTO, SuggestionDTO, TagDTO } from '@shared/contract/tags'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { pushUndo } from '../undo'
import { notifyChanged } from '../tasks/media-tasks'
import { notifyOrganize } from '../tags-api'
import { fold } from '../util'
import * as T from './model'
import { plural, touched } from './changes'

/** `tags.*` RPC handlers: hierarchy edits, photo assignments and AI suggestion review, all undoable. */

function tagDto(row: T.TagRow): TagDTO {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    path: row.path,
    kind: row.kind,
    color: row.color,
    synonyms: T.parseSynonyms(row.synonyms),
    exportable: !!row.exportable,
    count: row.photo_count
  }
}

function mustTag(id: number): T.TagRow {
  const tag = T.getTag(core.sql.db, id)
  if (!tag) throw new RpcError('NOT_FOUND', t('core.tags.notFound'))
  return tag
}

/**
 * Structural tag edit with undo: snapshot the affected subtrees, run `op`, re-run it on redo.
 * Photos carrying tags under `changedIds` (default: all snapshot ids) get their sidecars rewritten.
 */
async function structural(label: string, snapIds: number[], op: () => void, changedIds = snapIds): Promise<number[]> {
  const photos = T.photosWithTags(core.sql.db, changedIds)
  const snap = T.snapshotTags(core.sql.db, snapIds)
  core.sql.tx(op)
  pushUndo({
    label,
    undo: async () => {
      core.sql.tx(() => T.restoreTags(core.sql.db, snap))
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
  const snap = T.snapshotPairs(core.sql.db, ids, tagIds)
  const n = core.sql.tx(op)
  pushUndo({
    label,
    undo: async () => {
      core.sql.tx(() => T.restorePairs(core.sql.db, snap))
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

export const tagHandlers: HandlerModule = {
  'tags.list'() {
    // Vocabulary tags created for on-device suggestions stay out of the tree until a photo carries them.
    return core.sql
      .all<T.TagRow>(
        `SELECT * FROM tags WHERE NOT (kind = 'ai_vocab' AND photo_count = 0 AND NOT EXISTS (SELECT 1 FROM tags c WHERE c.parent_id = tags.id))
         ORDER BY path COLLATE NOCASE`
      )
      .map(tagDto)
  },

  'tags.search'({ text, limit }) {
    const f = fold(text).replace(/\s*[/>]\s*/g, '|')
    const n = limit ?? 20
    if (!f) return core.sql.all<T.TagRow>('SELECT * FROM tags ORDER BY photo_count DESC, path LIMIT ?', n).map(tagDto)
    const contains = `%${likeEscape(f)}%`
    const prefix = `${likeEscape(f)}%`
    return core.sql
      .all<T.TagRow>(
        `SELECT * FROM tags WHERE name_fold LIKE @contains ESCAPE '\\' OR lower(path) LIKE @contains ESCAPE '\\' OR lower(synonyms) LIKE @contains ESCAPE '\\'
         ORDER BY (name_fold = @exact) DESC, (name_fold LIKE @prefix ESCAPE '\\') DESC, photo_count DESC, path LIMIT @limit`,
        { contains, exact: f, prefix, limit: n }
      )
      .map(tagDto)
  },

  async 'tags.create'({ name, parentId }) {
    const segs = T.splitPath(name)
    if (!segs.length) throw new RpcError('VALIDATION', t('core.tags.nameEmpty'))
    const created: number[] = []
    const leaf = core.sql.tx(() => {
      let parent: number | null = parentId ?? null
      if (parent !== null) mustTag(parent)
      for (const s of segs) {
        const existing = T.findChild(core.sql.db, parent, s)
        parent = existing ? existing.id : T.createTag(core.sql.db, parent, s, 'user')
        if (!existing) created.push(parent)
      }
      return parent!
    })
    if (created.length) {
      let snap: T.TagSnapshot | null = null
      pushUndo({
        label: t('core.tags.createUndo', { path: segs.join(' › ') }),
        undo: () => {
          snap = T.snapshotTags(core.sql.db, [created[0]])
          core.sql.tx(() => T.deleteTag(core.sql.db, created[0]))
          notifyOrganize('tags')
        },
        redo: () => {
          if (snap) core.sql.tx(() => T.restoreTags(core.sql.db, snap!))
          notifyOrganize('tags')
        }
      })
    }
    notifyOrganize('tags')
    return tagDto(mustTag(leaf))
  },

  async 'tags.update'({ id, name, color, synonyms, exportable }) {
    const tag = mustTag(id)
    const fields = { color: tag.color, synonyms: tag.synonyms, exportable: tag.exportable }
    const nextFields = {
      color: color === undefined ? tag.color : color,
      synonyms: synonyms === undefined ? tag.synonyms : JSON.stringify([...new Set(synonyms.map((s) => s.normalize('NFC').trim()).filter(Boolean))]),
      exportable: exportable === undefined ? tag.exportable : exportable ? 1 : 0
    }
    const setFields = (v: typeof fields) =>
      core.sql.q('UPDATE tags SET color = ?, synonyms = ?, exportable = ? WHERE id = ?').run(v.color, v.synonyms, v.exportable, id)
    const renaming = name !== undefined && T.cleanSegment(name) !== tag.name
    const xmpRelevant = renaming || nextFields.exportable !== tag.exportable
    const op = () => {
      if (renaming) T.renameTag(core.sql.db, id, name!)
      setFields(nextFields)
    }
    if (xmpRelevant) {
      await structural(t(renaming ? 'core.tags.renameUndo' : 'core.tags.editUndo', { name: tag.name }), [id], op)
    } else {
      core.sql.tx(op)
      pushUndo({
        label: t('core.tags.editUndo', { name: tag.name }),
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
    const tag = mustTag(id)
    await structural(t('core.tags.moveUndo', { name: tag.name }), [id], () => T.moveTag(core.sql.db, id, parentId))
    return tagDto(mustTag(id))
  },

  async 'tags.merge'({ sourceIds, targetId }) {
    const target = mustTag(targetId)
    const sources = sourceIds.filter((s) => s !== targetId)
    for (const s of sources) mustTag(s)
    await structural(
      t('core.tags.mergeUndo', { count: sources.length, name: target.name }),
      [...sources, targetId],
      () => {
        for (const s of sources) if (T.getTag(core.sql.db, s)) T.mergeTag(core.sql.db, s, targetId)
      },
      sources
    )
    return tagDto(mustTag(targetId))
  },

  async 'tags.delete'({ ids }) {
    const existing = ids.filter((i) => T.getTag(core.sql.db, i))
    if (!existing.length) return { deleted: 0, photos: 0 }
    const deleted = new Set(existing.flatMap((i) => T.subtreeIds(core.sql.db, i))).size
    const names = existing.map((i) => mustTag(i).name)
    const photos = await structural(t('core.tags.deleteUndo', { count: existing.length, name: names[0] }), existing, () => {
      for (const i of existing) if (T.getTag(core.sql.db, i)) T.deleteTag(core.sql.db, i)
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
          if (segs.length) all.add(T.ensureTagPath(core.sql.db, segs, 'user'))
        }
      })
    }
    const tags = [...all]
    for (const tagId of tags) mustTag(tagId)
    if (!ids.length || !tags.length) return { count: 0, undoable: false, label: t('core.tags.nothingToTag') }
    const name = tags.length === 1 ? mustTag(tags[0]).name : ''
    await changePairs(t('core.tags.tagUndo', { photos: plural(ids.length) }), ids, tags, () => T.assignTags(core.sql.db, ids, tags, 'user'))
    return { count: ids.length, undoable: true, label: t('core.tags.tagged', { photos: plural(ids.length), count: tags.length, name }) }
  },

  async 'tags.remove'({ sel, tagIds }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return { count: 0, undoable: false, label: t('core.tags.nothingSelected') }
    const n = await changePairs(t('core.tags.removeUndo', { photos: plural(ids.length) }), ids, tagIds, () => T.unassignTags(core.sql.db, ids, tagIds))
    const name = tagIds.length === 1 ? mustTag(tagIds[0]).name : ''
    return { count: n, undoable: true, label: t('core.tags.removed', { count: tagIds.length, name, photos: plural(n) }) }
  },

  'tags.forSelection'({ sel }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return []
    return core.sql.all<SelectionTagDTO>(
      `SELECT t.id, t.path, t.name, t.color, count(*) AS count FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.status = 'accepted' AND pt.photo_id IN (SELECT value FROM json_each(?)) GROUP BY t.id ORDER BY t.path COLLATE NOCASE`,
      JSON.stringify(ids)
    )
  },

  'tags.suggestions'({ sel }) {
    const ids = resolveSelection(sel, 5000)
    if (!ids.length) return []
    return core.sql.all<SuggestionDTO>(
      `SELECT pt.photo_id AS photoId, pt.tag_id AS tagId, t.path, t.name, pt.confidence, pt.source, pt.model_id AS modelId,
         pt.model_version AS modelVersion, pt.created_at AS createdAt
       FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.status = 'suggested' AND pt.photo_id IN (SELECT value FROM json_each(?))
       ORDER BY pt.confidence DESC LIMIT 2000`,
      JSON.stringify(ids)
    )
  },

  async 'tags.review'({ sel, action, tagIds, minConfidence }) {
    const ids = resolveSelection(sel)
    const rows = core.sql.tx(() => T.reviewSuggestions(core.sql.db, ids, tagIds ?? null, action, minConfidence))
    if (!rows.length) return { count: 0, undoable: false, label: t('core.tags.noSuggestions') }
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
      label: t(action === 'accept' ? 'core.tags.acceptUndo' : 'core.tags.rejectUndo'),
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
    return { count: rows.length, undoable: true, label: t(action === 'accept' ? 'core.tags.accepted' : 'core.tags.rejected', { count: rows.length }) }
  }
}
