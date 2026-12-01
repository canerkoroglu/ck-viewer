import { z } from 'zod'
import { def } from './def'
import { SelectionSchema } from './common'
import type { BestReason, StackKind } from '../types'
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
  /** Suggested best shot (bursts only, once scored; core/stacks/best.ts). */
  bestId: number | null
  /** Why `bestId` is suggested (empty when there is none). */
  bestReasons: BestReason[]
  /** Per-member score within the burst, in `members` order (bursts only; members not scored yet are absent). */
  scores: ShotScoreDTO[]
}

/** Score components, each 0–1 (higher = better); a signal that was not measured is absent. */
export interface ShotComponents {
  /** Subject sharpness (faces when the burst shows people, else the central/sharpest region), relative to the burst. */
  sharpness?: number
  /** Face capture quality (Vision, else the face detector's quality), relative to the burst. */
  faceQuality?: number
  /** Eyes open (worst face of the frame). */
  eyesOpen?: number
  /** 1 − highlight/shadow clipping severity. */
  exposure?: number
  /** Little directional (motion) blur compared with the steadiest frame. */
  steadiness?: number
}

export interface ShotScoreDTO {
  photoId: number
  /** Weighted mean of the components, 0–1. */
  score: number
  components: ShotComponents
  best: boolean
}

/** What "Pick Best Shots" would do (counted before asking). */
export interface PickBestPreviewDTO {
  /** Bursts in scope with a suggested best shot. */
  bursts: number
  /** Bursts whose cover would change to the best shot. */
  covers: number
  /** Bursts left alone because their cover was set by hand. */
  skippedManual: number
  /** Unflagged photos (other frames) that "reject the others" would mark as rejected. */
  rejects: number
  /** Bursts in scope not scored yet (no best shot to apply). */
  unscored: number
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
  /**
   * Counts for "Pick Best Shots": the bursts of the selection (`sel`), or every burst in the library. Read-only.
   */
  'stacks.bestPreview': def<PickBestPreviewDTO>()(z.object({ sel: SelectionSchema.optional() }).strict()),
  /**
   * Make each burst's suggested best shot its cover (bursts with a hand-set cover are skipped) and, with `reject`,
   * mark the other unflagged frames rejected. Undoable as one step.
   */
  'stacks.pickBest': def<MutationResult>()(z.object({ sel: SelectionSchema.optional(), reject: z.boolean() }).strict()),
  /** Recompute RAW+JPEG pairs and bursts now. */
  'stacks.rescan': def<StacksSummaryDTO>()(z.object({}).strict()),
  /** Other members of the stacks of `ids` restricted to `kinds` (e.g. the RAW of a rejected JPEG). */
  'stacks.partners': def<number[]>()(z.object({ ids: Ids, kinds: z.array(z.enum(['raw_jpeg', 'burst', 'manual'])).min(1) }).strict())
}
