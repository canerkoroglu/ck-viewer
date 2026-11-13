import { z } from 'zod'
import { def } from './def'

/** Tags, albums, smart albums (collections). */
export const tagsMethods = {
  'tags.ping': def<true>()(z.object({}).strict())
}
