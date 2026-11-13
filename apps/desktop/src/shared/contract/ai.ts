import { z } from 'zod'
import { def } from './def'

/** AI model manager (install/activate/remove, status). */
export const aiMethods = {
  'ai.ping': def<true>()(z.object({}).strict())
}
