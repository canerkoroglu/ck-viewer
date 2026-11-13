import { z } from 'zod'
import { def } from './def'

/** Lightroom .lrcat / digiKam importers. */
export const importersMethods = {
  'importers.ping': def<true>()(z.object({}).strict())
}
