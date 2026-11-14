import { z } from 'zod'
import { def } from './def'

/** Semantic search (SigLIP 2) status/enable; ranked sources `semantic` / `similar` live in shared/query.ts. */

export interface SemanticStatusDTO {
  /** `semantic.enabled` setting. */
  enabled: boolean
  installed: boolean
  installing: boolean
  /** 0–1 while the model downloads. */
  progress: number | null
  modelName: string
  modelBytes: number
  license: string
  licenseUrl: string
  /** Photos with an image embedding. */
  indexed: number
  /** Photos in scope for indexing (non-video). */
  total: number
  /** Photos still queued for the `embed` task. */
  pending: number
  /** How many of the `photoIds` passed to search.status are embedded. */
  embeddedOf: number
  /** Default relevance floor for semantic results (`semantic.minScore`). */
  minScore: number
}

/** Default floors for find-similar, per ranking method. */
export const SIMILAR_MIN_SCORE = { embedding: 0.6, visual: 0.8 } as const

const ids = z.array(z.number().int()).max(1000)

export const searchMethods = {
  'search.status': def<SemanticStatusDTO>()(z.object({ photoIds: ids.optional() }).strict()),
  /** Turn semantic search on (downloads the model in the background if needed, then indexes) or off. */
  'search.setEnabled': def<SemanticStatusDTO>()(z.object({ on: z.boolean() }).strict())
}
