import type { Handler } from '@shared/rpc'
import { ai } from '../ctx'
import { f32, f32buf } from '../vectors'
import { log } from '../../node/log'
import { embedImages, embedTexts, releaseText } from '../clip/siglip'
import { VectorIndex, centroid } from '../clip/vector-index'
import { normalizeQuery } from '../clip/tokenizer'
import type { Rgb } from '../clip/preprocess'

/**
 * Image–text embeddings (SigLIP 2) and the in-memory similarity index (AI_ARCHITECTURE §5).
 * Canonical float32 vectors live in vectors.sqlite `image_embeddings`; the int8 matrix index per model is loaded
 * lazily on first use and updated incrementally on every write/remove. The text encoder is loaded on the first
 * query and released after TEXT_IDLE_MS without queries; recent query embeddings are cached so moving the
 * relevance slider does not re-encode.
 */

const TEXT_IDLE_MS = 3 * 60_000
const TEXT_CACHE = 64

const indexes = new Map<string, VectorIndex>()

function indexFor(modelId: string): VectorIndex | null {
  const hit = indexes.get(modelId)
  if (hit) return hit
  const first = ai.vectors.prepare('SELECT dim FROM image_embeddings WHERE model_id = ? LIMIT 1').get(modelId) as { dim: number } | undefined
  if (!first) return null
  const t0 = Date.now()
  const idx = new VectorIndex(first.dim)
  const rows = ai.vectors.prepare('SELECT photo_id, vec FROM image_embeddings WHERE model_id = ?').raw(true).iterate(modelId) as Iterable<[number, Buffer]>
  for (const [id, vec] of rows) idx.upsert(id, f32(vec))
  indexes.set(modelId, idx)
  log.info('image index loaded', { modelId, n: idx.size, ms: Date.now() - t0 })
  return idx
}

function floatVectors(modelId: string, ids: number[]): Float32Array[] {
  const q = ai.vectors.prepare('SELECT vec FROM image_embeddings WHERE model_id = ? AND photo_id = ?')
  const out: Float32Array[] = []
  for (const id of ids) {
    const r = q.get(modelId, id) as { vec: Buffer } | undefined
    if (r) out.push(f32(r.vec))
  }
  return out
}

let textTimer: NodeJS.Timeout | undefined
function touchText(textPath: string): void {
  clearTimeout(textTimer)
  textTimer = setTimeout(() => void releaseText(textPath).then(() => log.info('text encoder released')), TEXT_IDLE_MS)
  textTimer.unref()
}

const textCache = new Map<string, Float32Array>()
async function textVector(textModel: string, tokenizer: string, text: string): Promise<Float32Array> {
  const key = `${textModel}\n${normalizeQuery(text)}`
  const hit = textCache.get(key)
  touchText(textModel)
  if (hit) {
    textCache.delete(key)
    textCache.set(key, hit)
    return hit
  }
  const [q] = await embedTexts({ text: textModel, tokenizer }, [text])
  textCache.set(key, q)
  while (textCache.size > TEXT_CACHE) textCache.delete(textCache.keys().next().value!)
  return q
}

export interface Ranked {
  ids: number[]
  scores: number[]
}

function rank(idx: VectorIndex, q: Float32Array, limit: number, minScore: number): Ranked {
  const hits = idx.search(q, limit, minScore)
  return { ids: hits.map((h) => h.id), scores: hits.map((h) => h.score) }
}

export const handlers: Record<string, Handler> = {
  /** Embeds and stores the given analysis images; returns the stored photo ids. */
  async 'clip.embedImages'(p: { modelId: string; vision: string; items: { photoId: number; img: Rgb }[] }): Promise<number[]> {
    const vecs = await embedImages(
      p.vision,
      p.items.map((i) => i.img)
    )
    const now = Date.now()
    const ins = ai.vectors.prepare(
      `INSERT INTO image_embeddings(model_id, photo_id, dim, vec, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(model_id, photo_id) DO UPDATE SET dim = excluded.dim, vec = excluded.vec, created_at = excluded.created_at`
    )
    ai.vectors.transaction(() => {
      p.items.forEach((it, i) => ins.run(p.modelId, it.photoId, vecs[i].length, f32buf(vecs[i]), now))
    })()
    const idx = indexes.get(p.modelId)
    if (idx) p.items.forEach((it, i) => idx.upsert(it.photoId, vecs[i]))
    return p.items.map((i) => i.photoId)
  },

  /** Text → ranked photo ids (cosine ≥ minScore, best first). */
  async 'clip.search'(p: { modelId: string; text: string; textModel: string; tokenizer: string; limit: number; minScore: number }): Promise<Ranked> {
    const idx = indexFor(p.modelId)
    if (!idx) return { ids: [], scores: [] }
    const q = await textVector(p.textModel, p.tokenizer, p.text)
    return rank(idx, q, p.limit, p.minScore)
  },

  /** Ranks by the (centroid of the) given photos' embeddings; `null` when none of them is embedded. */
  'clip.similar'(p: { modelId: string; photoIds: number[]; limit: number; minScore: number }): Ranked | null {
    const idx = indexFor(p.modelId)
    if (!idx) return null
    const q = centroid(floatVectors(p.modelId, p.photoIds))
    return q ? rank(idx, q, p.limit, p.minScore) : null
  },

  /** Near-duplicate candidate pairs [a, b, cosine] among time-sorted items (see VectorIndex.nearPairs). */
  'clip.nearPairs'(p: {
    modelId: string
    items: { id: number; t: number }[]
    windowMs: number
    maxNeighbors: number
    threshold: number
  }): [number, number, number][] {
    const idx = indexFor(p.modelId)
    return idx ? idx.nearPairs(p.items, p.windowMs, p.maxNeighbors, p.threshold) : []
  },

  /** Number of embedded photos, and how many of `photoIds` are embedded. */
  'clip.count'(p: { modelId: string; photoIds?: number[] }): { total: number; of: number } {
    const idx = indexFor(p.modelId)
    if (!idx) return { total: 0, of: 0 }
    return { total: idx.size, of: (p.photoIds ?? []).filter((id) => idx.has(id)).length }
  },

  /** Drops embeddings of photos removed from the catalog (all models). */
  'clip.remove'(p: { photoIds: number[] }): void {
    const del = ai.vectors.prepare('DELETE FROM image_embeddings WHERE photo_id = ?')
    ai.vectors.transaction(() => {
      for (const id of p.photoIds) del.run(id)
    })()
    for (const idx of indexes.values()) for (const id of p.photoIds) idx.remove(id)
  }
}

export function init(): void {}
