import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { SIMILAR_MIN_SCORE, type SemanticStatusDTO } from '@shared/contract/search'
import { core } from '../ctx'
import { registerSourceResolver } from '../query'
import { setting, setSetting } from '../settings'
import { enqueue } from '../scheduler'
import { installModel, modelStatus } from '../models'
import { log } from '../../node/log'
import { SIGLIP, siglipFiles } from './model'
import { rankVisual, type VisualRow } from './similar'
// oxlint-disable-next-line import/no-unassigned-import -- intentional: the module registers the `embed` task on load (before feature inits).
import './embed'

/**
 * Semantic search and Find Similar as ranked query sources (SRCH-05, AI_ARCHITECTURE §5). The resolver ranks; the
 * query engine intersects with filters / search syntax and keeps the ranking.
 */

const SEMANTIC_LIMIT = 5000
const SIMILAR_LIMIT = 2000

interface Ranked {
  ids: number[]
  scores: number[]
}

function nameOf(id: number): string {
  const r = core.sql.get<{ name: string }>(`SELECT name FROM files WHERE photo_id = ? AND role = 'primary' LIMIT 1`, id)
  return r?.name ?? t('core.search.sources.photoFallback', { id: String(id) })
}

const VISUAL_SQL = `SELECT id, (phash >> 32) & 4294967295 AS hi, phash & 4294967295 AS lo, dominant_rgb AS rgb FROM photos WHERE phash IS NOT NULL`

function similarVisual(refIds: number[], minScore: number): Ranked {
  const rows = core.sql.all<VisualRow>(VISUAL_SQL)
  const want = new Set(refIds)
  const refs = rows.filter((r) => want.has(r.id))
  if (!refs.length) throw new RpcError('NOT_FOUND', t('core.search.errors.noThumbnail'))
  return rankVisual(refs, rows, minScore, SIMILAR_LIMIT)
}

export function initSearch(): void {
  registerSourceResolver('semantic', async (src, signal) => {
    if (src.kind !== 'semantic') throw new RpcError('VALIDATION', 'semantic source expected')
    const files = siglipFiles()
    if (!setting('semantic.enabled') || !files) throw new RpcError('VALIDATION', t('core.search.errors.semanticOff'))
    const r = await core.ai.call<Ranked>(
      'clip.search',
      {
        modelId: SIGLIP,
        text: src.text,
        textModel: files.text,
        tokenizer: files.tokenizer,
        limit: SEMANTIC_LIMIT,
        minScore: src.minScore ?? setting('semantic.minScore')
      },
      { signal, timeoutMs: 60_000 }
    )
    return { ids: r.ids, scores: r.scores, label: t('core.search.sources.semantic', { text: src.text }) }
  })

  registerSourceResolver('similar', async (src, signal) => {
    if (src.kind !== 'similar') throw new RpcError('VALIDATION', 'similar source expected')
    const refIds = src.photoIds?.length ? src.photoIds : [src.photoId]
    const label =
      refIds.length > 1 ? t('core.search.sources.similarMany', { count: refIds.length }) : t('core.search.sources.similarOne', { name: nameOf(refIds[0]) })
    const byEmbedding = await core.ai
      .call<Ranked | null>(
        'clip.similar',
        { modelId: SIGLIP, photoIds: refIds, limit: SIMILAR_LIMIT, minScore: src.minScore ?? SIMILAR_MIN_SCORE.embedding },
        { signal, timeoutMs: 60_000 }
      )
      .catch((err: unknown) => {
        // AI process / embeddings unavailable: fall back to visual (dHash) similarity below.
        log.warn('embedding similarity unavailable', String(err))
        return null
      })
    if (byEmbedding) return { ...byEmbedding, label }
    return { ...similarVisual(refIds, src.minScore ?? SIMILAR_MIN_SCORE.visual), label }
  })

  core.hooks.on('settings.changed', ({ key, value }) => {
    if (key === 'semantic.enabled' && value === true) enqueue('embed')
  })
  core.hooks.on('photos.removed', ({ ids }) => {
    void core.ai.call('clip.remove', { photoIds: ids }).catch((err: unknown) => log.warn('embedding cleanup failed', String(err)))
  })
}

export async function semanticStatus(photoIds: number[] = []): Promise<SemanticStatusDTO> {
  const m = modelStatus().find((s) => s.id === SIGLIP)!
  // Expected: the AI process may not be running (model not installed / disabled) → report 0 indexed.
  const counts = await core.ai.call<{ total: number; of: number }>('clip.count', { modelId: SIGLIP, photoIds }).catch(() => ({ total: 0, of: 0 }))
  const total = core.sql.val(`SELECT count(*) AS n FROM photos WHERE media_type <> 'video'`) ?? 0
  const pending = core.sql.val(`SELECT count(*) AS n FROM processing_state WHERE task = 'embed' AND status = 'pending'`) ?? 0
  return {
    enabled: setting('semantic.enabled'),
    installed: m.installed,
    installing: m.installing,
    progress: m.progress,
    modelName: m.name,
    modelBytes: m.bytes,
    license: m.license,
    licenseUrl: m.licenseUrl,
    indexed: counts.total,
    total,
    pending,
    embeddedOf: counts.of,
    minScore: setting('semantic.minScore')
  }
}

/** Enable: persist the setting, download the model in the background if needed, then backfill the index. */
export async function setSemanticEnabled(on: boolean): Promise<SemanticStatusDTO> {
  await setSetting('semantic.enabled', on)
  if (on && !siglipFiles()) {
    void installModel(SIGLIP)
      .then(() => {
        enqueue('embed')
        core.emit('toast', { message: t('core.search.semantic.installed'), kind: 'success' })
      })
      .catch((err: unknown) => {
        log.warn('semantic model install failed', String(err))
        core.emit('toast', { message: t('core.search.semantic.installFailed', { error: err instanceof Error ? err.message : String(err) }), kind: 'error' })
      })
  }
  return semanticStatus()
}
