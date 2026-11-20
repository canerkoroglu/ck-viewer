import type { Database } from 'better-sqlite3'
import { VOCAB, VOCAB_VERSION, tagNameOf, type VocabEntry } from '@shared/ai-vocab'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { enqueue, registerTask } from '../scheduler'
import { setting } from '../settings'
import { modelVersion } from '../models'
import { createTag, findChild } from '../tags/model'
import { notifyChanged } from '../tasks/media-tasks'
import { log } from '../../node/log'
import { SIGLIP, siglipFiles } from './model'

/**
 * `labels` (AI-04): on-device zero-shot scene/object labels from the stored SigLIP 2 image embedding against the
 * curated vocabulary (shared/ai-vocab.ts, scored in the AI process). Labels land in `ai_labels` (model id + version,
 * calibrated score; the `ai_label` smart-album rule reads them) and as `ai_local` tag suggestions (dashed chips,
 * reviewed in the Tags panel). Accepted and rejected rows are never touched again, so a rejection is remembered.
 */

export interface PhotoLabels {
  photoId: number
  labels: { label: string; score: number }[]
}

const byLabel = new Map(VOCAB.map((v) => [v.label, v]))

/** Stored with every label/suggestion: model release + vocabulary/calibration version. */
export const labelModelVersion = (): string => `${modelVersion(SIGLIP)}; vocab ${VOCAB_VERSION}`

/**
 * Tag a label is suggested as: an existing tag of that name under its default category, else any existing tag with
 * that name (the user's own vocabulary wins), else a new `ai_vocab` tag under the category (re-created as a
 * category if the user deleted it) or at the top level.
 */
function tagFor(db: Database, v: VocabEntry, cache: Map<string, number>): number {
  const hit = cache.get(v.label)
  if (hit !== undefined) return hit
  const name = tagNameOf(v.label)
  const cat = v.category ? findChild(db, null, v.category) : undefined
  const id =
    (cat && findChild(db, cat.id, name)?.id) ??
    db.prepare<[string], number>('SELECT id FROM tags WHERE name_fold = ? ORDER BY photo_count DESC, id LIMIT 1').pluck().get(v.label) ??
    createTag(db, v.category ? (cat?.id ?? createTag(db, null, v.category, 'category')) : null, name, 'ai_vocab')
  cache.set(v.label, id)
  return id
}

/**
 * Replaces the photos' labels of `modelId` and refreshes their pending `ai_local` suggestions from it. Returns the
 * number of suggestion rows added or updated.
 */
export function storeLabels(db: Database, rows: PhotoLabels[], modelId: string, version: string, now = Date.now()): number {
  const delLabels = db.prepare('DELETE FROM ai_labels WHERE photo_id = ? AND model_id = ?')
  const insLabel = db.prepare('INSERT INTO ai_labels(photo_id, label, score, model_id, model_version, created_at) VALUES (?,?,?,?,?,?)')
  // Only this model's still-pending suggestions are refreshed; accepted, rejected and manual rows win.
  const upsert = db.prepare(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, model_version, created_at)
     VALUES (?,?, 'suggested', 'ai_local', ?,?,?,?)
     ON CONFLICT(photo_id, tag_id) DO UPDATE SET confidence = excluded.confidence, model_version = excluded.model_version,
       created_at = excluded.created_at
     WHERE photo_tags.status = 'suggested' AND photo_tags.source = 'ai_local' AND photo_tags.model_id = excluded.model_id`
  )
  const dropStale = db.prepare(
    `DELETE FROM photo_tags WHERE photo_id = ? AND status = 'suggested' AND source = 'ai_local' AND model_id = ?
       AND tag_id NOT IN (SELECT value FROM json_each(?))`
  )
  const cache = new Map<string, number>()
  let n = 0
  db.transaction(() => {
    for (const r of rows) {
      delLabels.run(r.photoId, modelId)
      const tagIds: number[] = []
      for (const l of r.labels) {
        const v = byLabel.get(l.label)
        if (!v) continue
        insLabel.run(r.photoId, l.label, l.score, modelId, version, now)
        const tagId = tagFor(db, v, cache)
        tagIds.push(tagId)
        n += upsert.run(r.photoId, tagId, l.score, modelId, version, now).changes
      }
      dropStale.run(r.photoId, modelId, JSON.stringify(tagIds))
    }
  })()
  return n
}

registerTask({
  name: 'labels',
  version: VOCAB_VERSION,
  get label() {
    return t('core.search.jobs.labels')
  },
  resource: 'ai',
  priority: 55,
  batch: 64,
  background: true,
  after: ['embed'],
  enabled: () => setting('semantic.enabled') && setting('ai.tagSuggestions') && siglipFiles() !== null,
  scopeSql: `p.media_type <> 'video'`,
  async run(ids) {
    const files = siglipFiles()
    if (!files) throw new Error('semantic search model is not installed')
    const rows = await core.ai.call<PhotoLabels[]>(
      'clip.labels',
      { modelId: SIGLIP, textModel: files.text, tokenizer: files.tokenizer, photoIds: ids },
      { timeoutMs: 300_000 }
    )
    const n = storeLabels(core.sql.db, rows, SIGLIP, labelModelVersion())
    if (n) core.emit('tags.changed', {})
    notifyChanged(rows.filter((r) => r.labels.length).map((r) => r.photoId))
    log.debug('zero-shot labels', { photos: rows.length, suggestions: n })
  }
})

core.hooks.on('settings.changed', ({ key, value }) => {
  if (key === 'ai.tagSuggestions' && value === true) enqueue('labels')
})
