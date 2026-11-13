import { z } from 'zod'
import { def } from './def'

/** Search syntax suggestions, semantic search, find similar. */
export const searchMethods = {
  'search.ping': def<true>()(z.object({}).strict())
}
