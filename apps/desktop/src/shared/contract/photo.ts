import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'
import type { PhotoDetailDTO, ProxyStatusDTO } from '../types'

export interface MutationResult {
  count: number
  undoable: boolean
  label: string
}

/** One ExifTool group of the "All Metadata" dump (META-03). */
export interface MetadataGroupDTO {
  group: string
  tags: Record<string, unknown>
}

export const photoMethods = {
  'photo.detail': def<PhotoDetailDTO>()(z.object({ id: Id }).strict()),
  /**
   * All metadata grouped by ExifTool group, read from the file (sidecar groups are suffixed " (sidecar)"); when the file
   * is offline, the catalog's last ungrouped copy as one group.
   */
  'photo.metadataRaw': def<{ groups: MetadataGroupDTO[]; live: boolean }>()(z.object({ id: Id }).strict()),
  'photo.setRating': def<MutationResult>()(z.object({ sel: SelectionSchema, rating: z.number().int().min(0).max(5) }).strict()),
  'photo.setLabel': def<MutationResult>()(z.object({ sel: SelectionSchema, label: z.enum(['red', 'yellow', 'green', 'blue', 'purple']).nullable() }).strict()),
  'photo.setFlag': def<MutationResult>()(z.object({ sel: SelectionSchema, flag: z.enum(['pick', 'reject']).nullable() }).strict()),
  'photo.setFavorite': def<MutationResult>()(z.object({ sel: SelectionSchema, favorite: z.boolean() }).strict()),
  'photo.toggleFavorite': def<MutationResult>()(z.object({ sel: SelectionSchema }).strict()),
  'photo.setHidden': def<MutationResult>()(z.object({ sel: SelectionSchema, hidden: z.boolean() }).strict()),
  /**
   * Photo › Rotate: turn stills clockwise by `by` (90 = right, -90 = left, 180), or `reset` to the file's own
   * orientation. Catalog-only (originals untouched; the XMP sidecar carries tiff:Orientation); videos are skipped. Undoable.
   */
  'photo.rotate': def<MutationResult>()(
    z
      .object({ sel: SelectionSchema, by: z.union([z.literal(90), z.literal(-90), z.literal(180)]).optional(), reset: z.literal(true).optional() })
      .strict()
      .refine((p) => (p.by === undefined) !== (p.reset === undefined), 'pass by or reset')
  ),
  /** Text fields for every selected photo (META-04); omitted fields are unchanged, null/empty clears. */
  'photo.setText': def<MutationResult>()(
    z
      .object({
        sel: SelectionSchema,
        title: z.string().max(2000).nullable().optional(),
        caption: z.string().max(20000).nullable().optional(),
        creator: z.string().max(500).nullable().optional(),
        copyright: z.string().max(2000).nullable().optional()
      })
      .strict()
  ),
  'photo.markViewed': def<void>()(z.object({ id: Id }).strict()),
  /** Resolve a selection to ids (bounded). */
  'photo.resolve': def<number[]>()(z.object({ sel: SelectionSchema, limit: z.number().int().max(500000).optional() }).strict()),
  'edit.undo': def<{ label: string } | null>()(z.object({}).strict()),
  'edit.redo': def<{ label: string } | null>()(z.object({}).strict()),
  /**
   * Playable copy for ck://media/<id> (part 'media') or the Live Photo motion ck://live/<id> (part 'live').
   * `start: true` begins the H.264 proxy transcode when one is needed; progress arrives as `media.proxy.progress`.
   */
  'photo.proxyStatus': def<ProxyStatusDTO>()(z.object({ id: Id, part: z.enum(['media', 'live']).optional(), start: z.boolean().optional() }).strict())
}
