import { z } from 'zod'
import { def } from './def'

/** Map clusters, places tree, reverse geocoding, location edits. */
export const geoMethods = {
  'geo.ping': def<true>()(z.object({}).strict())
}
