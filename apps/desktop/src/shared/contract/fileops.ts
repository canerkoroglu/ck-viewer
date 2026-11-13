import { z } from 'zod'
import { def } from './def'

/** Batch rename, export, catalog backup/restore, date shift. */
export const fileopsMethods = {
  'fileops.ping': def<true>()(z.object({}).strict())
}
