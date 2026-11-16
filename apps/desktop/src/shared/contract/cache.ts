import { z } from 'zod'
import { def } from './def'

/** Settings › Maintenance › Caches (SYS-04): disk use per derived cache, size caps, clear per kind. */

export const CACHE_KINDS = ['thumbnails', 'previews', 'full', 'proxies', 'faceCrops', 'embeddings'] as const
export type CacheKind = (typeof CACHE_KINDS)[number]

export interface CacheStatDTO {
  kind: CacheKind
  bytes: number
  /** Cached entries (null when not countable cheaply, e.g. embeddings). */
  items: number | null
  /** Size cap in GB from settings (null = no cap: face crops are small; embeddings are needed for search). */
  capGB: number | null
}

export const cacheMethods = {
  'cache.stats': def<CacheStatDTO[]>()(z.object({}).strict()),
  /** Delete one cache kind; everything is rebuilt on demand (embeddings: re-queued and recomputed in the background). */
  'cache.clear': def<CacheStatDTO[]>()(z.object({ kind: z.enum(CACHE_KINDS) }).strict())
}
