import { z } from 'zod'
import { def } from './def'

/** Automatic events/trips. */
export const eventsMethods = {
  'events.ping': def<true>()(z.object({}).strict())
}
