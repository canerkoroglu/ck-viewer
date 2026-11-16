import { z } from 'zod'
import { def } from './def'
import { SelectionSchema } from './common'
import type { FolderDTO, RootDTO, CoreStatusDTO, ColorLabel, MediaType } from '../types'
import type { Source } from '../query'

/** Folder or root reference for tree navigation. */
export const FolderRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('root'), id: z.number().int() }).strict(),
  z.object({ kind: z.literal('folder'), id: z.number().int() }).strict()
])
export type FolderRef = z.infer<typeof FolderRefSchema>

/** A folder-tree destination: the grid source plus what the sidebar/breadcrumb need to show it. */
export interface FolderTargetDTO {
  source: Extract<Source, { kind: 'root' } | { kind: 'folder' }>
  label: string
  rootId: number
  /** Folder id of the target (the root's '' folder for roots). */
  folderId: number
  /** Ancestor folder ids below the root, top-down (excluding the target): the sidebar expands these. */
  ancestors: number[]
  /** Breadcrumb from the root down to the target (inclusive). */
  crumbs: { label: string; source: FolderTargetDTO['source'] }[]
  /** Absolute path on disk (display only). */
  path: string
  /** Photos in the subtree. */
  photoCount: number
}

export interface FolderHitDTO extends FolderTargetDTO {
  /** Path relative to the root ('' for roots). */
  relPath: string
  rootName: string
  score: number
}

export type ResolvePathDTO =
  | { status: 'inside'; target: FolderTargetDTO; exact: boolean; /** Unmatched remainder below the deepest catalogued folder. */ rest: string }
  | { status: 'outside'; path: string; exists: boolean; isDir: boolean }
  | { status: 'invalid' }

/** A photo moved to the macOS Trash by CK Viewer (Recently Deleted, kept 30 days). */
export interface TrashItemDTO {
  id: number
  name: string
  originalPath: string
  size: number
  deletedAt: number
  mediaType: MediaType | null
  width: number | null
  height: number | null
  takenAt: number | null
  hasThumb: boolean
  /** Catalog edits restored on Put Back. */
  rating: number
  label: ColorLabel | null
  tagCount: number
  albumCount: number
  /** The library folder it came from is still catalogued (Put Back re-links it). */
  inLibrary: boolean
}

export type PutBackDTO =
  | { status: 'restored'; path: string; photoId: number | null; renamed: boolean; restoredTags: number; restoredAlbums: number }
  /** Something now exists at the original path; retry with `onConflict: 'keepBoth'`. */
  | { status: 'conflict'; path: string }
  /** macOS refused to list the Trash (Full Disk Access); Finder's Put Back still works. */
  | { status: 'needs-access'; trashDir: string }
  | { status: 'not-found' }

/** Path opened from Finder ("Open With", dock drop) → where it is in the library. */
export type LocatePathDTO = { status: 'inside'; target: FolderTargetDTO; photoId: number | null } | { status: 'outside'; isDir: boolean; exists: boolean }

/** Photos of a selection whose original file is missing; `focus` is the "Locate File…" target. */
export interface MissingSelectionDTO {
  ids: number[]
  focus: { id: number; name: string; /** Last known absolute path. */ path: string } | null
}

/**
 * "Locate File…" outcome. `confirm`: the picked file's fingerprint differs from the catalogued one (`mismatch`)
 * and/or another catalog entry already sits at that path (`replaces`, removed on confirm); pass `confirm` to
 * `library.confirmLocate` to re-link anyway.
 */
export type LocateFileDTO =
  { status: 'relinked' } | { status: 'confirm'; confirm: string; mismatch: boolean; replaces: { photoId: number; name: string } | null }

export const libraryMethods = {
  'core.status': def<CoreStatusDTO>()(z.object({}).strict()),
  /** pathToken is issued by main after a native folder dialog or a validated drop. */
  'library.addRoot': def<RootDTO>()(z.object({ pathToken: z.string().min(8).max(64) }).strict()),
  'library.removeRoot': def<void>()(z.object({ id: z.number().int() }).strict()),
  'library.relocateRoot': def<RootDTO>()(z.object({ id: z.number().int(), pathToken: z.string().min(8).max(64) }).strict()),
  'library.listRoots': def<RootDTO[]>()(z.object({}).strict()),
  'library.folderChildren': def<FolderDTO[]>()(z.object({ rootId: z.number().int(), parentId: z.number().int().nullable() }).strict()),
  'library.rescan': def<void>()(z.object({ rootId: z.number().int().optional() }).strict()),
  'library.setRootOptions': def<RootDTO>()(z.object({ id: z.number().int(), watch: z.boolean().optional(), facesEnabled: z.boolean().optional() }).strict()),
  'library.counts': def<Record<string, number>>()(z.object({}).strict()),
  /** Years collection (COL-04): visible photos per year taken, newest first. */
  'library.years': def<{ year: number; count: number }[]>()(z.object({}).strict()),
  /** Cameras (make + model as the `camera` rule field compares it) of visible photos, most used first. */
  'library.cameras': def<{ camera: string; make: string | null; model: string | null; count: number }[]>()(z.object({}).strict()),
  'library.purgeMissing': def<{ removed: number }>()(z.object({ ids: z.array(z.number().int()).optional() }).strict()),
  /** Ranked fuzzy folder/root search (names + path segments, case/diacritics-insensitive); `boost` = recent picks. */
  'library.searchFolders': def<FolderHitDTO[]>()(
    z.object({ text: z.string().max(500), limit: z.number().int().min(1).max(200).default(30), boost: z.array(z.number().int()).max(50).optional() }).strict()
  ),
  /** Typed/pasted absolute path (`~` allowed) → deepest catalogued folder, or "outside the library". */
  'library.resolvePath': def<ResolvePathDTO>()(z.object({ path: z.string().min(1).max(4096) }).strict()),
  /** Previous / next folder in sidebar depth-first order, or the parent; `from` null = start of the tree. */
  'library.folderNav': def<FolderTargetDTO | null>()(z.object({ from: FolderRefSchema.nullable(), dir: z.enum(['next', 'prev', 'parent']) }).strict()),
  /** Breadcrumb/ancestors for a folder or root. */
  'library.folderTarget': def<FolderTargetDTO | null>()(z.object({ ref: FolderRefSchema }).strict()),
  /** Display aspect ratio ×1000 (0 = unknown) for every photo of an open query, in query order (justified/masonry grid). */
  'library.queryAspects': def<number[]>()(z.object({ queryId: z.string().max(64) }).strict()),
  /** Sorted query positions (and the ids there) of the given photos, absent ids dropped: viewer "step through selection". */
  'library.queryPositions': def<{ positions: number[]; ids: number[] }>()(
    z.object({ queryId: z.string().max(64), ids: z.array(z.number().int()).max(100000) }).strict()
  ),
  // Recently Deleted ------------------------------------------------------------------------------
  'trash.list': def<{ items: TrashItemDTO[]; total: number }>()(z.object({ limit: z.number().int().min(1).max(5000).default(2000) }).strict()),
  'trash.count': def<number>()(z.object({}).strict()),
  /** Thumbnail kept at trash time as a data: URL (null if the photo never had one). */
  'trash.thumb': def<string | null>()(z.object({ id: z.number().int() }).strict()),
  /** Move the item back from the Trash to its original folder, rescan it and re-apply rating/label/tags/albums. */
  'trash.putBack': def<PutBackDTO>()(z.object({ id: z.number().int(), onConflict: z.enum(['ask', 'keepBoth']).default('ask') }).strict()),
  /** "Empty from list": forget items (the files in the Trash are not touched). */
  'trash.forget': def<number>()(z.object({ ids: z.array(z.number().int()).min(1).max(5000) }).strict()),
  /** Finder "Open With": a file or folder path → catalogued folder (+ photo), or outside the library. */
  'library.locatePath': def<LocatePathDTO>()(z.object({ path: z.string().min(1).max(4096) }).strict()),
  /** Missing-file photos among a selection (photo context menu: Locate File… / Remove from Catalog…). */
  'library.missingIn': def<MissingSelectionDTO>()(z.object({ sel: SelectionSchema, focusId: z.number().int().nullable() }).strict()),
  /** Re-link a missing photo to the file picked in the open dialog (token from `dialog.openFile`). */
  'library.locateFile': def<LocateFileDTO>()(z.object({ photoId: z.number().int(), pathToken: z.string().min(8).max(64) }).strict()),
  'library.confirmLocate': def<LocateFileDTO>()(z.object({ confirm: z.string().uuid() }).strict())
}
