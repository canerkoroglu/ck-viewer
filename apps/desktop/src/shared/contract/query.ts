import { z } from 'zod'
import { def } from './def'
import { QuerySpecSchema } from '../query'
import type { TileDTO } from '../types'

export interface QueryOpenResult {
  queryId: string
  /** Grid tiles: one per collapsed stack, plus inline-expanded members. */
  total: number
  /** Matching photos before stack collapse (what sidebar counts measure); equals `total` when nothing collapses. */
  photos: number
  /** Present for ranked sources (semantic/similar). */
  ranked: boolean
  label?: string
}

export interface DateBucket {
  /** 'YYYY-MM' or 'YYYY-MM-DD' */
  key: string
  start: number
  count: number
}

/** Per-row columns for the list view (camera, exposure, file) that tiles don't carry. */
export interface RowDetailDTO {
  id: number
  size: number | null
  ext: string | null
  /** Root display name + folder path relative to the root. */
  folder: string | null
  make: string | null
  model: string | null
  lens: string | null
  iso: number | null
  fNumber: number | null
  exposure: number | null
  focal: number | null
}

export const queryMethods = {
  'query.open': def<QueryOpenResult>()(z.object({ spec: QuerySpecSchema }).strict()),
  'query.window': def<TileDTO[]>()(z.object({ queryId: z.string(), start: z.number().int().min(0), count: z.number().int().min(1).max(1000) }).strict()),
  'query.close': def<void>()(z.object({ queryId: z.string() }).strict()),
  'query.positionOf': def<number>()(z.object({ queryId: z.string(), photoId: z.number().int() }).strict()),
  'query.ids': def<number[]>()(z.object({ queryId: z.string(), start: z.number().int().min(0).optional(), count: z.number().int().optional() }).strict()),
  /** Group positions for timeline headers/scrubber. */
  'query.dateBuckets': def<DateBucket[]>()(z.object({ queryId: z.string(), granularity: z.enum(['day', 'month', 'year']) }).strict()),
  /** Visible range hint: boosts thumbnail generation for these indexes. */
  'query.visible': def<void>()(z.object({ queryId: z.string(), start: z.number().int().min(0), count: z.number().int().min(0).max(2000) }).strict()),
  /** List-view columns for a batch of photo ids (renderer caches by id). */
  'query.rowDetails': def<RowDetailDTO[]>()(z.object({ ids: z.array(z.number().int()).max(1000) }).strict())
}
