import { z } from 'zod'
import { def } from './def'

/** Duplicate groups (exact/size/content/near) and bulk resolution. */
export const dupesMethods = {
  'dupes.ping': def<true>()(z.object({}).strict())
}
