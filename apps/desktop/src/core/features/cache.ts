import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { HandlerModule } from '@shared/contract'
import type { CacheKind, CacheStatDTO } from '@shared/contract/cache'
import { core } from '../ctx'
import { setting } from '../settings'
import { enqueue } from '../scheduler'
import {
  clearFaceCrops,
  clearPreviews,
  clearThumbs,
  faceCropStats,
  fullCache,
  previewStats,
  proxyCache,
  thumbStats,
  trimPreviews,
  trimThumbs
} from '../assets/cache'
import { log } from '../../node/log'

/** Cache management (SYS-04): sizes per kind, caps (LRU eviction), clear per kind — feature module (handlers + init). */

const fileSize = (p: string): number => {
  try {
    return statSync(p).size
  } catch {
    return 0 // not created yet
  }
}

function stats(): CacheStatDTO[] {
  const vectors = join(core.env.catalogDir, 'vectors.sqlite')
  return [
    { kind: 'thumbnails', ...thumbStats(), capGB: setting('cache.thumbsGB') },
    { kind: 'previews', ...previewStats(), capGB: setting('cache.previewsGB') },
    { kind: 'full', ...fullCache.stats(), capGB: setting('media.fullCacheGB') },
    { kind: 'proxies', ...proxyCache.stats(), capGB: setting('media.proxyCacheGB') },
    { kind: 'faceCrops', ...faceCropStats(), capGB: null },
    { kind: 'embeddings', bytes: fileSize(vectors) + fileSize(`${vectors}-wal`), items: null, capGB: null }
  ]
}

/** Semantic-search and face vectors: deleted in the AI process, then every photo is queued to compute them again. */
async function clearEmbeddings(): Promise<void> {
  await core.ai.call('clip.clear', {}, { timeoutMs: 600_000 })
  // Also compacts vectors.sqlite (VACUUM + WAL truncate).
  await core.ai.call('faces.clear', {}, { timeoutMs: 600_000 })
  for (const task of ['embed', 'faces', 'faces_hq']) enqueue(task, undefined, true)
  core.emit('query.invalidated', { reason: 'embeddings cleared' })
}

async function clear(kind: CacheKind): Promise<void> {
  if (kind === 'thumbnails') clearThumbs()
  else if (kind === 'previews') await clearPreviews()
  else if (kind === 'full') await fullCache.clear()
  else if (kind === 'proxies') await proxyCache.clear()
  else if (kind === 'faceCrops') clearFaceCrops()
  else await clearEmbeddings()
  log.info('cache cleared', { kind })
}

let trimming = false
async function trimAll(): Promise<void> {
  if (trimming) return
  trimming = true
  try {
    trimThumbs()
    await trimPreviews()
    await fullCache.trim()
    await proxyCache.trim()
  } catch (err) {
    log.warn('cache trim failed', String(err))
  } finally {
    trimming = false
  }
}

const CAP_KEYS: Record<string, true> = { 'cache.thumbsGB': true, 'cache.previewsGB': true, 'media.fullCacheGB': true, 'media.proxyCacheGB': true }
const TRIM_EVERY_MS = 10 * 60_000

export const handlers: HandlerModule = {
  'cache.stats': () => stats(),
  'cache.clear': async ({ kind }) => {
    await clear(kind)
    return stats()
  }
}

export function init(): void {
  let lastTrim = 0
  core.hooks.on('idle.tick', () => {
    if (Date.now() - lastTrim < TRIM_EVERY_MS) return
    lastTrim = Date.now()
    void trimAll()
  })
  core.hooks.on('settings.changed', ({ key }) => {
    if (Object.hasOwn(CAP_KEYS, key)) void trimAll()
  })
}
