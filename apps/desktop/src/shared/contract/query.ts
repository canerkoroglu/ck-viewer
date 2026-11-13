import { z } from 'zod'
import { def } from './def'
import { QuerySpecSchema } from '../query'
import type { TileDTO } from '../types'

export interface QueryOpenResult {
  queryId: string
  total: number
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

export const queryMethods = {
  'query.open': def<QueryOpenResult>()(z.object({ spec: QuerySpecSchema }).strict()),
  'query.window': def<TileDTO[]>()(
    z.object({ queryId: z.string(), start: z.number().int().min(0), count: z.number().int().min(1).max(1000) }).strict()
  ),
  'query.close': def<void>()(z.object({ queryId: z.string() }).strict()),
  'query.positionOf': def<number>()(z.object({ queryId: z.string(), photoId: z.number().int() }).strict()),
  'query.ids': def<number[]>()(
    z.object({ queryId: z.string(), start: z.number().int().min(0).optional(), count: z.number().int().optional() }).strict()
  ),
  /** Group positions for timeline headers/scrubber. */
  'query.dateBuckets': def<DateBucket[]>()(
    z.object({ queryId: z.string(), granularity: z.enum(['day', 'month', 'year']) }).strict()
  ),
  /** Visible range hint: boosts thumbnail generation for these indexes. */
  'query.visible': def<void>()(
    z.object({ queryId: z.string(), start: z.number().int().min(0), count: z.number().int().min(0).max(2000) }).strict()
  )
}
