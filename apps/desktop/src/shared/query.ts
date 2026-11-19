import { z } from 'zod'

/**
 * Rule AST shared by smart albums, filter bar, and structured search syntax.
 * Compiled to parameterised SQL by core/rules-sql.ts (whitelist of fields; no user string is interpolated).
 */

export const RULE_FIELDS = [
  'rating',
  'label',
  'flag',
  'favorite',
  'hidden',
  'media_type',
  'format',
  'taken',
  'imported',
  'viewed',
  'camera',
  'lens',
  'iso',
  'focal',
  'aperture',
  'exposure',
  'tag',
  'person',
  'album',
  'folder',
  'root',
  'has_gps',
  'has_faces',
  'face_count',
  'unnamed_faces',
  'country',
  'admin1',
  'city',
  'bbox',
  /** GPS image direction (camera heading), degrees 0–360; `between` with min > max wraps through north. */
  'direction',
  'event',
  /** Event details (shared/event-details.ts): type, name, cast member, venue, city (the shown place, not GPS), date. */
  'event_type',
  'event_name',
  'event_cast',
  'event_venue',
  'event_city',
  /** Calendar date 'YYYY-MM-DD': `=`/`day`, `month`, `year`, `between` (local-as-UTC ms), `within_days`, null tests. */
  'event_date',
  'text',
  'filename',
  'size',
  'width',
  'height',
  'megapixels',
  'blur',
  /** AI-03 exposure quality: 'under' | 'over' | 'ok' (measured photos only; see shared/exposure.ts). */
  'exposure_quality',
  'duplicate',
  /** AI-04 zero-shot label: 'label' or ['label', minScore 0–1]. */
  'ai_label',
  /** AI-06: text was recognised in the photo on this computer (a non-dismissed OCR row). */
  'has_text',
  /** RATE-05 user-defined labels: values are label ids or names. */
  'custom_label',
  'missing',
  'ids'
] as const
export type RuleField = (typeof RULE_FIELDS)[number]

export const RULE_CMPS = [
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'between',
  'contains',
  'starts',
  'in',
  'not_in',
  'has',
  'has_exact',
  'not_has',
  'is_null',
  'not_null',
  'year',
  'month',
  'day',
  'within_days'
] as const
export type RuleCmp = (typeof RULE_CMPS)[number]

const RuleValue = z.union([z.number(), z.string(), z.boolean(), z.null(), z.array(z.union([z.number(), z.string()]))])
export type RuleValue = z.infer<typeof RuleValue>

export interface RuleLeaf {
  field: RuleField
  cmp: RuleCmp
  value: RuleValue
}
export interface RuleGroup {
  op: 'and' | 'or'
  rules: RuleNode[]
}
export interface RuleNot {
  op: 'not'
  rule: RuleNode
}
export type RuleNode = RuleLeaf | RuleGroup | RuleNot

export const RuleLeafSchema = z.object({ field: z.enum(RULE_FIELDS), cmp: z.enum(RULE_CMPS), value: RuleValue }).strict()

export const RuleNodeSchema: z.ZodType<RuleNode> = z.lazy(() =>
  z.union([
    RuleLeafSchema,
    z.object({ op: z.enum(['and', 'or']), rules: z.array(RuleNodeSchema).max(200) }).strict(),
    z.object({ op: z.literal('not'), rule: RuleNodeSchema }).strict()
  ])
)

export const isLeaf = (n: RuleNode): n is RuleLeaf => 'field' in n
export const and = (...rules: RuleNode[]): RuleGroup => ({ op: 'and', rules })

export const BUILTIN_KEYS = [
  'all',
  'favorites',
  'recent_imported',
  'recent_viewed',
  'unrated',
  'picks',
  'rejected',
  'hidden',
  'missing',
  'no_gps',
  'has_gps',
  'videos',
  'raw',
  'unidentified_faces',
  'blurry'
] as const
export type BuiltinKey = (typeof BUILTIN_KEYS)[number]

/** Where the grid's base set comes from. Every sidebar node maps to one Source. */
export const SourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), key: z.enum(BUILTIN_KEYS) }).strict(),
  z.object({ kind: z.literal('folder'), id: z.number().int(), recursive: z.boolean().default(true) }).strict(),
  z.object({ kind: z.literal('root'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('album'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('smart'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('tag'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('person'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('cluster'), id: z.number().int() }).strict(),
  z
    .object({
      kind: z.literal('place'),
      cc: z.string().max(3),
      admin1: z.string().max(200).optional(),
      city: z.string().max(200).optional()
    })
    .strict(),
  z.object({ kind: z.literal('event'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('year'), year: z.number().int(), month: z.number().int().min(1).max(12).optional() }).strict(),
  z
    .object({
      kind: z.literal('bbox'),
      minLat: z.number(),
      minLon: z.number(),
      maxLat: z.number(),
      maxLon: z.number()
    })
    .strict(),
  z.object({ kind: z.literal('dupgroup'), id: z.number().int() }).strict(),
  z
    .object({
      kind: z.literal('similar'),
      photoId: z.number().int(),
      /** Multi-selection "Find similar to selection": ranks by the centroid of these photos. */
      photoIds: z.array(z.number().int()).max(1000).optional(),
      minScore: z.number().optional()
    })
    .strict(),
  z.object({ kind: z.literal('semantic'), text: z.string().min(1).max(500), minScore: z.number().optional() }).strict(),
  z.object({ kind: z.literal('ids'), ids: z.array(z.number().int()).max(100000), label: z.string().max(200).optional() }).strict(),
  /** Members of one stack (RAW+JPEG pair, burst, manual), cover first. Never collapsed. */
  z.object({ kind: z.literal('stack'), id: z.number().int() }).strict(),
  /** Photos with one custom label (RATE-05). */
  z.object({ kind: z.literal('label'), id: z.number().int() }).strict(),
  /** One "Shows" entry: event name, plus date and venue (null = none, omitted = any); see shared/event-details.ts showRule. */
  z
    .object({
      kind: z.literal('show'),
      name: z.string().min(1).max(500),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
      venue: z.string().max(500).nullable().optional()
    })
    .strict()
])
export type Source = z.infer<typeof SourceSchema>

/**
 * Grid sort keys. Besides dates/name/rating/size: `pixels` (width × height), `label` (red → purple), `flag`
 * (picks → rejects), `type` (file format), camera (make + model), lens, ISO, aperture, shutter, focal length and
 * folder. Photos without a value sort last in both directions.
 */
export const SORT_KEYS = [
  'taken',
  'imported',
  'name',
  'rating',
  'size',
  'modified',
  'pixels',
  'label',
  'flag',
  'type',
  'camera',
  'lens',
  'iso',
  'aperture',
  'shutter',
  'focal',
  'folder',
  'score',
  'manual',
  'random'
] as const
export type SortKey = (typeof SORT_KEYS)[number]

/** Recently Viewed holds at most this many photos (BRW-11); older views are pruned. */
export const RECENT_VIEWED_MAX = 500

export const QuerySpecSchema = z
  .object({
    source: SourceSchema,
    rules: RuleNodeSchema.optional(),
    text: z.string().max(1000).optional(),
    sort: z
      .object({ key: z.enum(SORT_KEYS), dir: z.enum(['asc', 'desc']) })
      .strict()
      .optional(),
    includeHidden: z.boolean().optional(),
    /**
     * One tile per stack (its cover, or the first matching member when the cover is filtered out). Omitted = the
     * `grid.collapseStacks` setting. Never applies to `stack`, `ids` and `dupgroup` sources.
     */
    collapseStacks: z.boolean().optional()
  })
  .strict()
export type QuerySpec = z.infer<typeof QuerySpecSchema>
