import { z } from 'zod'
import { def } from './def'
import { SelectionSchema } from './common'
import type { StackKind } from '../types'
import type { MutationResult } from './photo'

/**
 * Stacks: RAW+JPEG pairs and bursts (automatic) plus manual stacks. Collapsed queries show one tile per stack;
 * actions on a collapsed tile apply to that tile (the cover) only — expand the stack (inline or `{kind:'stack'}`)
 * to act on individual members.
 */

export interface StackDTO {
  id: number
  kind: StackKind
  coverId: number | null
  /** Cover chosen by the user ("Set as cover"); automatic passes keep it. */
  coverManual: boolean
  /** Cover first, then capture order. */
  members: number[]
}

export interface StacksSummaryDTO {
  stacks: number
  byKind: Record<StackKind, number>
  /** Photos inside stacks. */
  photos: number
  scanning: boolean
  lastPassAt: number | null
}

const Ids = z.array(z.number().int()).max(100000)

export const stacksMethods = {
  'stacks.summary': def<StacksSummaryDTO>()(z.object({}).strict()),
  'stacks.get': def<StackDTO | null>()(z.object({ id: z.number().int() }).strict()),
  'stacks.forPhoto': def<StackDTO | null>()(z.object({ photoId: z.number().int() }).strict()),
  /**
   * Expand/collapse stacks inline (session state shared by every collapsed query). With `queryId`, that open query
   * is re-collapsed in place and its new total returned (the renderer resets its tile cache for the same id);
   * `collapsed: false` = the query shows every member anyway (nothing changed — open the stack instead).
   * `all` = every stack with a head in `queryId`.
   */
  'stacks.setExpanded': def<{ total: number | null; collapsed: boolean; expanded: number[] }>()(
    z
      .object({ queryId: z.string().optional(), stackIds: Ids.optional(), all: z.boolean().optional(), expanded: z.boolean() })
      .strict()
      .refine((p) => !!p.stackIds !== !!p.all, 'pass stackIds or all')
      .refine((p) => !p.all || !!p.queryId, 'all needs queryId')
  ),
  /** Manual stack from the selection (≥ 2 photos); they leave their current stacks. Undoable. */
  'stacks.create': def<MutationResult & { stackId: number | null }>()(z.object({ sel: SelectionSchema, coverId: z.number().int().optional() }).strict()),
  /** Dissolve the stacks containing the selected photos (not re-stacked automatically). Undoable. */
  'stacks.unstack': def<MutationResult>()(z.object({ sel: SelectionSchema }).strict()),
  /** Take the selected photos out of their stacks. Undoable. */
  'stacks.remove': def<MutationResult>()(z.object({ sel: SelectionSchema }).strict()),
  'stacks.setCover': def<MutationResult>()(z.object({ photoId: z.number().int() }).strict()),
  /** Recompute RAW+JPEG pairs and bursts now. */
  'stacks.rescan': def<StacksSummaryDTO>()(z.object({}).strict()),
  /** Other members of the stacks of `ids` restricted to `kinds` (e.g. the RAW of a rejected JPEG). */
  'stacks.partners': def<number[]>()(z.object({ ids: Ids, kinds: z.array(z.enum(['raw_jpeg', 'burst', 'manual'])).min(1) }).strict())
}
