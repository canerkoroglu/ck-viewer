import { z } from 'zod'
import { def } from './def'

/** LLM providers, consent, AI descriptions/tag suggestions. */
export const llmMethods = {
  'llm.ping': def<true>()(z.object({}).strict())
}
