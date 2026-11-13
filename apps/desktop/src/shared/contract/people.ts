import { z } from 'zod'
import { def } from './def'

/** People, faces, clusters, review queue, face models. */
export const peopleMethods = {
  'people.ping': def<true>()(z.object({}).strict())
}
