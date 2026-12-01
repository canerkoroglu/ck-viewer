import { z } from 'zod'
import { def } from './def'

/** Lightroom Classic `.lrcat` / digiKam `digikam4.db` / Apple Photos `.photoslibrary` importers (read-only sources). */

export const ImportKindSchema = z.enum(['lightroom', 'digikam', 'applephotos'])
export type ImportKind = z.infer<typeof ImportKindSchema>

export const ImportOptionsSchema = z
  .object({
    /** Ratings, color labels, pick/reject flags, titles and captions (Apple Photos: favorites, hidden, titles, captions). */
    metadata: z.boolean().default(true),
    /** Replace existing non-empty ratings/labels/flags/titles/captions (off: only fill empty values). */
    overwrite: z.boolean().default(false),
    keywords: z.boolean().default(true),
    /** Lightroom collections / Apple Photos albums → albums under an "Imported from …" album folder (digiKam has none). */
    collections: z.boolean().default(true),
    /** Named face regions → people (seeds recognition). */
    faces: z.boolean().default(true),
    /** GPS locations, only for photos without one (Apple Photos). */
    location: z.boolean().default(true)
  })
  .strict()
export type ImportOptions = z.output<typeof ImportOptionsSchema>

/** Planned changes for one field family: `fill` = target empty, `conflict` = target differs (applied only with overwrite). */
export interface FieldDiff {
  fill: number
  conflict: number
}

/** The Apple Photos library's originals folder and how it is catalogued (Apple Photos previews only). */
export interface PhotosLibraryDTO {
  /** `…/Photos Library.photoslibrary/originals` (or `Masters` in old libraries). */
  originalsPath: string
  /** Library folder (root) the originals are catalogued under: the read-only originals root, or an enclosing folder. */
  rootId: number | null
  rootName: string | null
  /** That library folder is still being scanned: photos match once it finishes (`importers.rematch`). */
  scanning: boolean
  /** Enclosing library folder whose scan patterns include the bundle (then its files are catalogued there). */
  enclosingRoot: string | null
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
  /** Photos to mark as favorite / hidden, and to give a location (none yet in CK). Apple Photos only. */
  favorites?: number
  hidden?: number
  locations?: number
  /** Source photos whose original is not on this Mac (iCloud "Optimize Mac Storage"), by original file name (capped). */
  notDownloaded?: number
  notDownloadedNames?: string[]
  photosLibrary?: PhotosLibraryDTO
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
  /** Apple Photos: favorites / hidden set, locations added (absent in runs recorded before these existed). */
  favorites?: number
  hidden?: number
  locations?: number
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
        options: ImportOptionsSchema.default({ metadata: true, overwrite: false, keywords: true, collections: true, faces: true, location: true })
      })
      .strict()
  ),
  /**
   * Apple Photos: add the library's originals folder as a read-only library folder (CK never writes inside the bundle),
   * wait for its scan, then match the previewed run again. Returns the refreshed preview.
   */
  'importers.addLibraryRoot': def<ImportPreviewDTO>()(z.object({ runId: z.number().int().positive() }).strict()),
  /** Wait for the source's library folder scan (if running) and match a previewed run against the library again. */
  'importers.rematch': def<ImportPreviewDTO>()(z.object({ runId: z.number().int().positive() }).strict()),
  'importers.history': def<ImportRunDTO[]>()(z.object({ limit: z.number().int().min(1).max(500).optional() }).strict()),
  /** Revert everything a past run applied (from the persisted record); the run becomes `undone`. */
  'importers.undo': def<ImportRunDTO>()(z.object({ runId: z.number().int().positive() }).strict())
}
