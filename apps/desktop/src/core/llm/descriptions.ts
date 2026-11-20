import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { MutationResult } from '@shared/contract'
import type { AiDescriptionDTO } from '@shared/contract/llm'
import { core } from '../ctx'
import { setColumn } from '../mutate'

/** Stored AI descriptions (ai_descriptions): list, accept as caption, reject. */

interface DescRow {
  id: number
  photo_id: number
  kind: AiDescriptionDTO['kind']
  text: string
  lang: string | null
  origin: 'local' | 'cloud'
  model_id: string
  provider_id: number | null
  provider_name: string | null
  status: AiDescriptionDTO['status']
  model_version: string | null
  confidence: number | null
  created_at: number
}

export function descriptions(photoId: number): AiDescriptionDTO[] {
  // Provider answers only: on-device catalog-model rows (no provider) are listed by vision/index.ts localTexts.
  const rows = core.sql.all<DescRow>(
    `SELECT d.*, p.name AS provider_name FROM ai_descriptions d LEFT JOIN llm_providers p ON p.id = d.provider_id
     WHERE d.photo_id = ? AND d.status <> 'rejected' AND d.provider_id IS NOT NULL ORDER BY d.created_at DESC LIMIT 20`,
    photoId
  )
  return rows.map((r) => ({
    id: r.id,
    photoId: r.photo_id,
    kind: r.kind,
    text: r.text,
    lang: r.lang,
    origin: r.origin,
    modelId: r.model_id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    status: r.status,
    modelVersion: r.model_version ?? null,
    confidence: r.confidence ?? null,
    createdAt: r.created_at
  }))
}

interface DescTextRow {
  photo_id: number
  text: string
}

export async function applyDescriptionAsCaption(id: number): Promise<MutationResult> {
  const d = core.sql.get<DescTextRow>('SELECT photo_id, text FROM ai_descriptions WHERE id = ?', id)
  if (!d) throw new RpcError('NOT_FOUND', t('core.llm.errors.descriptionNotFound'))
  const label = t('core.llm.undo.useDescription')
  const count = await setColumn([d.photo_id], 'caption', d.text, label)
  core.sql.q(`UPDATE ai_descriptions SET status = 'accepted' WHERE id = ?`).run(id)
  core.emit('llm.changed', {})
  return { count, undoable: true, label }
}

export function rejectDescription(id: number): void {
  const photoId = core.sql.val('SELECT photo_id FROM ai_descriptions WHERE id = ?', id)
  if (photoId === undefined) throw new RpcError('NOT_FOUND', t('core.llm.errors.descriptionNotFound'))
  core.sql.q(`UPDATE ai_descriptions SET status = 'rejected' WHERE id = ?`).run(id)
  core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)').run(photoId)
  core.emit('llm.changed', {})
}
