import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'
import { QuerySpecSchema, RuleNodeSchema, type RuleNode } from '../query'
import type { MutationResult } from './photo'

/** Tags, albums, smart albums (collections), date shift, XMP sync status. */

export interface TagDTO {
  id: number
  parentId: number | null
  name: string
  /** Full path, segments joined with '|'. */
  path: string
  kind: 'user' | 'category' | 'ai_vocab' | 'imported'
  color: string | null
  synonyms: string[]
  exportable: boolean
  /** Photos with this exact tag (accepted). */
  count: number
}

export interface SelectionTagDTO {
  id: number
  path: string
  name: string
  color: string | null
  /** Selected photos carrying the tag (accepted). */
  count: number
}

export interface SuggestionDTO {
  photoId: number
  tagId: number
  path: string
  name: string
  confidence: number | null
  source: string
  modelId: string | null
  modelVersion: string | null
  createdAt: number
}

export interface AlbumDTO {
  id: number
  parentId: number | null
  kind: 'album' | 'folder'
  name: string
  count: number
  coverPhotoId: number | null
  position: number
  source: string | null
}

export interface SmartAlbumDTO {
  id: number
  name: string
  rule: RuleNode
  parentAlbumId: number | null
  position: number
  count: number
}

export interface XmpStatusDTO {
  enabled: boolean
  pending: number
  failed: number
  /** Photos with sidecar conflicts waiting for Keep / Use file / Merge (META-06). */
  conflicts: number
}

const Name = z.string().min(1).max(300)
const TagIds = z.array(Id).min(1).max(1000)

export const tagsMethods = {
  // Tags ----------------------------------------------------------------------------------------
  'tags.list': def<TagDTO[]>()(z.object({}).strict()),
  /** Autocomplete: name / path / synonym match, most used first. */
  'tags.search': def<TagDTO[]>()(z.object({ text: z.string().max(300), limit: z.number().int().min(1).max(100).optional() }).strict()),
  /** `name` may be a path ('Places|Italy|Rome' or 'Places > Italy'); missing segments are created. */
  'tags.create': def<TagDTO>()(z.object({ name: Name, parentId: Id.nullable().optional() }).strict()),
  'tags.update': def<TagDTO>()(
    z
      .object({
        id: Id,
        name: Name.optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .nullable()
          .optional(),
        synonyms: z.array(z.string().min(1).max(200)).max(100).optional(),
        exportable: z.boolean().optional()
      })
      .strict()
  ),
  'tags.move': def<TagDTO>()(z.object({ id: Id, parentId: Id.nullable() }).strict()),
  'tags.merge': def<TagDTO>()(z.object({ sourceIds: TagIds, targetId: Id }).strict()),
  'tags.delete': def<{ deleted: number; photos: number }>()(z.object({ ids: TagIds }).strict()),
  /** Apply existing tags (ids) and/or tag paths (created on demand) to the selection. */
  'tags.apply': def<MutationResult>()(
    z.object({ sel: SelectionSchema, tagIds: z.array(Id).max(1000).optional(), paths: z.array(Name).max(100).optional() }).strict()
  ),
  'tags.remove': def<MutationResult>()(z.object({ sel: SelectionSchema, tagIds: TagIds }).strict()),
  /** Tags on the selected photos with per-tag counts (multi-selection inspector). */
  'tags.forSelection': def<SelectionTagDTO[]>()(z.object({ sel: SelectionSchema }).strict()),
  'tags.suggestions': def<SuggestionDTO[]>()(z.object({ sel: SelectionSchema }).strict()),
  /** Accept / reject AI suggestions; `minConfidence` = "accept all ≥ x". Rejections are remembered. */
  'tags.review': def<MutationResult>()(
    z
      .object({
        sel: SelectionSchema,
        action: z.enum(['accept', 'reject']),
        tagIds: z.array(Id).max(1000).optional(),
        minConfidence: z.number().min(0).max(1).optional()
      })
      .strict()
  ),

  // Albums --------------------------------------------------------------------------------------
  'albums.list': def<AlbumDTO[]>()(z.object({}).strict()),
  'albums.create': def<AlbumDTO>()(
    z.object({ name: Name, kind: z.enum(['album', 'folder']), parentId: Id.nullable().optional(), sel: SelectionSchema.optional() }).strict()
  ),
  'albums.rename': def<AlbumDTO>()(z.object({ id: Id, name: Name }).strict()),
  'albums.setCover': def<void>()(z.object({ id: Id, photoId: Id }).strict()),
  /** Move an album/folder under a folder (null = top level), before sibling `beforeId` (null = end). */
  'albums.move': def<void>()(z.object({ id: Id, parentId: Id.nullable(), beforeId: Id.nullable().optional() }).strict()),
  'albums.delete': def<MutationResult>()(z.object({ id: Id }).strict()),
  'albums.add': def<MutationResult>()(z.object({ albumId: Id, sel: SelectionSchema }).strict()),
  'albums.removePhotos': def<MutationResult>()(z.object({ albumId: Id, sel: SelectionSchema }).strict()),
  /** Manual order: move photos (in order) before `beforeId` (null = end). */
  'albums.reorder': def<void>()(z.object({ albumId: Id, photoIds: z.array(Id).min(1).max(10000), beforeId: Id.nullable() }).strict()),

  // Smart albums --------------------------------------------------------------------------------
  'smart.list': def<SmartAlbumDTO[]>()(z.object({}).strict()),
  'smart.get': def<SmartAlbumDTO>()(z.object({ id: Id }).strict()),
  'smart.save': def<SmartAlbumDTO>()(z.object({ id: Id.optional(), name: Name, rule: RuleNodeSchema, parentAlbumId: Id.nullable().optional() }).strict()),
  'smart.duplicate': def<SmartAlbumDTO>()(z.object({ id: Id }).strict()),
  'smart.delete': def<MutationResult>()(z.object({ id: Id }).strict()),
  /** Rule equivalent of a grid query (source + filters + search) for "Save current search as smart album". */
  'smart.fromQuery': def<{ rule: RuleNode; note: string | null }>()(z.object({ spec: QuerySpecSchema }).strict()),

  // Date / time shift (META-07) -------------------------------------------------------------------
  'organize.shiftDate': def<MutationResult>()(
    z
      .object({
        sel: SelectionSchema,
        /** Shift by a signed number of minutes (days/hours/minutes combined by the caller). */
        deltaMinutes: z
          .number()
          .int()
          .min(-525600 * 200)
          .max(525600 * 200)
          .optional(),
        /** Or set an exact local wall-clock time (local-as-UTC ms, the taken_local convention). */
        setLocal: z.number().int().optional(),
        /** And/or set the time-zone offset in minutes east of UTC (null = unknown / remove), META-07. */
        offsetMin: z.number().int().min(-720).max(840).nullable().optional(),
        /** With `offsetMin`: shift the wall-clock time by the offset change so the moment in time stays the same. */
        keepInstant: z.boolean().optional()
      })
      .strict()
      .refine((p) => p.deltaMinutes === undefined || p.setLocal === undefined, 'Pass at most one of deltaMinutes or setLocal')
      .refine((p) => p.deltaMinutes !== undefined || p.setLocal !== undefined || p.offsetMin !== undefined, 'Nothing to change')
  ),

  // XMP sync ------------------------------------------------------------------------------------
  'xmp.status': def<XmpStatusDTO>()(z.object({}).strict()),
  /** Re-queue sidecar writes (selection, or every pending photo) including failed ones. */
  'xmp.syncNow': def<XmpStatusDTO>()(z.object({ sel: SelectionSchema.optional() }).strict())
}
