import { z } from 'zod'
import { def } from './def'

/** Lightroom Classic `.lrcat` / digiKam `digikam4.db` importers (read-only source catalogs). */

export const ImportKindSchema = z.enum(['lightroom', 'digikam'])
export type ImportKind = z.infer<typeof ImportKindSchema>

export const ImportOptionsSchema = z
  .object({
    /** Ratings, color labels, pick/reject flags, titles and captions. */
    metadata: z.boolean().default(true),
    /** Replace existing non-empty ratings/labels/flags/titles/captions (off: only fill empty values). */
    overwrite: z.boolean().default(false),
    keywords: z.boolean().default(true),
    /** Lightroom collections → albums under an "Imported from Lightroom" album folder (digiKam has none). */
    collections: z.boolean().default(true),
    /** Named face regions → people (seeds recognition). */
    faces: z.boolean().default(true)
  })
  .strict()
export type ImportOptions = z.output<typeof ImportOptionsSchema>

/** Planned changes for one field family: `fill` = target empty, `conflict` = target differs (applied only with overwrite). */
export interface FieldDiff {
  fill: number
  conflict: number
}

export interface ImportPreviewDTO {
  runId: number
  kind: ImportKind
  sourcePath: string
  /** Source images considered (virtual copies / trashed items excluded). */
  images: number
  matched: number
  matchedByPath: number
  matchedByName: number
  unmatched: number
  /** Source paths that matched no catalog photo (capped, see `unmatchedTruncated`). */
  unmatchedPaths: string[]
  unmatchedTruncated: boolean
  /** Distinct keywords applied to matched photos, and (photo, keyword) pairs. */
  keywords: number
  keywordAssignments: number
  collections: number
  collectionItems: number
  /** Named face regions on matched photos and distinct person names. */
  faces: number
  people: number
  ratings: FieldDiff
  labels: FieldDiff
  flags: FieldDiff
  text: FieldDiff
  /** Source color labels with no CK equivalent (name → photo count). */
  unmappedLabels: Record<string, number>
  /** Human-readable notes (skipped smart collections, virtual copies, …). */
  notes: string[]
}

export interface ImportResultStats {
  photosUpdated: number
  ratings: number
  labels: number
  flags: number
  text: number
  tagsCreated: number
  tagsAssigned: number
  albumsCreated: number
  albumItems: number
  faces: number
  peopleCreated: number
}

export type ImportRunStatus = 'preview' | 'running' | 'done' | 'failed' | 'undone'

export interface ImportRunDTO {
  id: number
  kind: ImportKind | 'xmp'
  sourcePath: string
  status: ImportRunStatus
  createdAt: number
  finishedAt: number | null
  preview: ImportPreviewDTO | null
  options: ImportOptions | null
  result: ImportResultStats | null
  error: string | null
  /** The changes this run applied are recorded and can be reverted (also after a restart). */
  canUndo: boolean
  /**
   * After undo: albums, keywords, people and faces it recorded but left in place — changed or replaced since the import,
   * or recorded by an older version without stable identities (those rows can't be told apart from new ones).
   */
  undoKept: number
}

const Token = z.string().min(8).max(64)

export const importersMethods = {
  /** Read the source catalog (never modified), match it against the library, store a `preview` run. */
  'importers.preview': def<ImportPreviewDTO>()(z.object({ kind: ImportKindSchema, pathToken: Token }).strict()),
  /** Apply a previewed run (`runId`) or read + apply in one go (`kind` + `pathToken`). Undoable as one step. */
  'importers.apply': def<ImportRunDTO>()(
    z
      .object({
        runId: z.number().int().positive().optional(),
        kind: ImportKindSchema.optional(),
        pathToken: Token.optional(),
        options: ImportOptionsSchema.default({ metadata: true, overwrite: false, keywords: true, collections: true, faces: true })
      })
      .strict()
  ),
  'importers.history': def<ImportRunDTO[]>()(z.object({ limit: z.number().int().min(1).max(500).optional() }).strict()),
  /** Revert everything a past run applied (from the persisted record); the run becomes `undone`. */
  'importers.undo': def<ImportRunDTO>()(z.object({ runId: z.number().int().positive() }).strict())
}
