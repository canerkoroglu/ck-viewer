import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'
import type { MutationResult } from './photo'
import { OWNED_FIELDS, type OwnedField, type OwnedValue } from '../xmp-owned'

/** Metadata safety (META-02/05/06) and custom labels (RATE-05). */

/** A field another app changed in the sidecar while it was also changed in CK (META-06). */
export interface XmpConflictDTO {
  field: OwnedField
  ck: OwnedValue
  file: OwnedValue
  at: number
}

/** Embedded and sidecar values differ; the sidecar value is in use (META-02). */
export interface XmpDifferenceDTO {
  field: OwnedField
  embedded: OwnedValue
  sidecar: OwnedValue
}

export interface PhotoMetaStateDTO {
  conflicts: XmpConflictDTO[]
  differences: XmpDifferenceDTO[]
  /** Latest sidecar write that can be reverted (META-05). */
  revert: { at: number; fields: string[] } | null
}

export interface CustomLabelDTO {
  id: number
  name: string
  count: number
}

const Field = z.enum(OWNED_FIELDS)
const LabelName = z.string().trim().min(1).max(80)

export const metadataMethods = {
  'xmp.photoState': def<PhotoMetaStateDTO>()(z.object({ id: Id }).strict()),
  /** Resolve conflicts of the selection (one field or all): keep the CK value, use the file value, or merge keywords. */
  'xmp.resolve': def<MutationResult>()(z.object({ sel: SelectionSchema, action: z.enum(['keep', 'file', 'merge']), field: Field.optional() }).strict()),
  /** Use the embedded value instead of the sidecar's (written to the sidecar). */
  'xmp.useEmbedded': def<MutationResult>()(z.object({ id: Id, field: Field }).strict()),
  /** Ids of every photo with a pending conflict (for "Show Photos with Conflicts"). */
  'xmp.conflictPhotos': def<number[]>()(z.object({}).strict()),
  /** Revert the latest sidecar write of each selected photo (catalog values and sidecar). */
  'xmp.revert': def<MutationResult>()(z.object({ sel: SelectionSchema }).strict()),

  'labels.list': def<CustomLabelDTO[]>()(z.object({}).strict()),
  'labels.create': def<CustomLabelDTO>()(z.object({ name: LabelName }).strict()),
  'labels.rename': def<void>()(z.object({ id: Id, name: LabelName }).strict()),
  'labels.delete': def<void>()(z.object({ id: Id }).strict()),
  /** Add (`on`) or remove a custom label on the selection (undoable). */
  'labels.assign': def<MutationResult>()(z.object({ sel: SelectionSchema, id: Id, on: z.boolean() }).strict()),
  /** Custom labels of a photo (inspector). */
  'labels.ofPhoto': def<number[]>()(z.object({ id: Id }).strict())
}
