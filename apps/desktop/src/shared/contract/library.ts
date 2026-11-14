import { z } from 'zod'
import { def } from './def'
import type { FolderDTO, RootDTO, CoreStatusDTO } from '../types'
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

export const libraryMethods = {
  'core.status': def<CoreStatusDTO>()(z.object({}).strict()),
  /** pathToken is issued by main after a native folder dialog or a validated drop. */
  'library.addRoot': def<RootDTO>()(z.object({ pathToken: z.string().min(8).max(64) }).strict()),
  'library.removeRoot': def<void>()(z.object({ id: z.number().int() }).strict()),
  'library.relocateRoot': def<RootDTO>()(z.object({ id: z.number().int(), pathToken: z.string().min(8).max(64) }).strict()),
  'library.listRoots': def<RootDTO[]>()(z.object({}).strict()),
  'library.folderChildren': def<FolderDTO[]>()(
    z.object({ rootId: z.number().int(), parentId: z.number().int().nullable() }).strict()
  ),
  'library.rescan': def<void>()(z.object({ rootId: z.number().int().optional() }).strict()),
  'library.setRootOptions': def<RootDTO>()(
    z.object({ id: z.number().int(), watch: z.boolean().optional(), facesEnabled: z.boolean().optional() }).strict()
  ),
  'library.counts': def<Record<string, number>>()(z.object({}).strict()),
  'library.purgeMissing': def<{ removed: number }>()(z.object({ ids: z.array(z.number().int()).optional() }).strict()),
  /** Ranked fuzzy folder/root search (names + path segments, case/diacritics-insensitive); `boost` = recent picks. */
  'library.searchFolders': def<FolderHitDTO[]>()(
    z
      .object({ text: z.string().max(500), limit: z.number().int().min(1).max(200).default(30), boost: z.array(z.number().int()).max(50).optional() })
      .strict()
  ),
  /** Typed/pasted absolute path (`~` allowed) → deepest catalogued folder, or "outside the library". */
  'library.resolvePath': def<ResolvePathDTO>()(z.object({ path: z.string().min(1).max(4096) }).strict()),
  /** Previous / next folder in sidebar depth-first order, or the parent; `from` null = start of the tree. */
  'library.folderNav': def<FolderTargetDTO | null>()(
    z.object({ from: FolderRefSchema.nullable(), dir: z.enum(['next', 'prev', 'parent']) }).strict()
  ),
  /** Breadcrumb/ancestors for a folder or root. */
  'library.folderTarget': def<FolderTargetDTO | null>()(z.object({ ref: FolderRefSchema }).strict()),
  /** Display aspect ratio ×1000 (0 = unknown) for every photo of an open query, in query order (justified/masonry grid). */
  'library.queryAspects': def<number[]>()(z.object({ queryId: z.string().max(64) }).strict()),
  /** Sorted query positions (and the ids there) of the given photos, absent ids dropped: viewer "step through selection". */
  'library.queryPositions': def<{ positions: number[]; ids: number[] }>()(
    z.object({ queryId: z.string().max(64), ids: z.array(z.number().int()).max(100000) }).strict()
  )
}
