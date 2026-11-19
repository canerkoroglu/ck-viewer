import { z } from 'zod'
import { def } from './def'
import { Id, SelectionSchema } from './common'

/** Batch rename (LIB-08), export (LIB-10), catalog backup & restore (LIB-11). */

export const RenameOptionsSchema = z
  .object({
    template: z.string().min(1).max(300),
    start: z.number().int().min(0).max(1_000_000_000).default(1),
    sort: z.enum(['taken', 'name', 'selection']).default('taken'),
    onConflict: z.enum(['suffix', 'skip']).default('suffix'),
    /** RAW+JPEG (and other same-stem) pairs share one sequence number. */
    keepPairs: z.boolean().default(true)
  })
  .strict()
export type RenameOptions = z.output<typeof RenameOptionsSchema>

/** Organize into Folders (LIB-09): move photos into template folders inside a library folder. */
export const OrganizeOptionsSchema = z
  .object({
    /** Target library folder (roots.id); files never leave the library. */
    rootId: Id,
    /** Folder path template, '/' separates folders: `{date:YYYY}/{date:YYYY-MM-DD}`. */
    template: z.string().min(1).max(300),
    /** Optional file name template (as in Rename Files); null keeps the names. */
    rename: z.string().min(1).max(300).nullable().default(null),
    onConflict: z.enum(['suffix', 'skip']).default('suffix'),
    /** Remove source folders the move leaves empty. */
    removeEmpty: z.boolean().default(true)
  })
  .strict()
export type OrganizeOptions = z.output<typeof OrganizeOptionsSchema>

/** What to organize: a photo selection, or every photo in a folder (with sub-folders) or library folder. */
export const OrganizeScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('selection'), sel: SelectionSchema }).strict(),
  z.object({ kind: z.literal('folder'), folderId: Id }).strict(),
  z.object({ kind: z.literal('root'), rootId: Id }).strict()
])
export type OrganizeScope = z.output<typeof OrganizeScopeSchema>

export const ExportOptionsSchema = z
  .object({
    mode: z.enum(['original', 'jpeg']).default('jpeg'),
    longEdge: z.number().int().min(128).max(16000).default(2048),
    quality: z.number().int().min(30).max(100).default(85),
    /** all = original metadata + catalog rating/keywords/title/caption; strip_gps = same without location; none = nothing. */
    metadata: z.enum(['all', 'strip_gps', 'none']).default('strip_gps'),
    template: z.string().min(1).max(300).default('{name}'),
    onConflict: z.enum(['suffix', 'skip']).default('suffix'),
    /** Copy XMP sidecars next to exported originals (original mode with metadata). */
    sidecars: z.boolean().default(true)
  })
  .strict()
export type ExportOptions = z.output<typeof ExportOptionsSchema>

export interface RenameItemDTO {
  photoId: number
  from: string
  to: string
  status: 'rename' | 'unchanged' | 'resolved' | 'skipped' | 'blocked'
  reason?: string
  sidecars: number
}

export interface RenamePreviewDTO {
  total: number
  rename: number
  unchanged: number
  resolved: number
  skipped: number
  blocked: number
  /** First N items plus every conflict/blocked item (capped). */
  items: RenameItemDTO[]
  error?: string
}

export interface OrganizeItemDTO {
  photoId: number
  /** Path inside its library folder (`Trip/IMG_1.JPG`). */
  from: string
  /** Path inside the target library folder (`2025/2025-05-01/IMG_1.JPG`). */
  to: string
  status: 'move' | 'unchanged' | 'resolved' | 'skipped' | 'blocked'
  reason?: string
  /** XMP sidecars and Live Photo motion files moving with it. */
  sidecars: number
  /** Not selected: moves along as the RAW+JPEG partner of a selected photo. */
  companion: boolean
}

export interface OrganizePreviewDTO {
  /** Photos in the plan (the selection plus RAW+JPEG partners). */
  total: number
  move: number
  unchanged: number
  resolved: number
  skipped: number
  blocked: number
  /** Partners added to the selection. */
  companions: number
  /** Files that move (photos + sidecars + motion files). */
  files: number
  /** Folders the move creates. */
  newFolders: number
  /** Display name of the target library folder. */
  rootName: string
  /** Library folders the photos are in now (the sheet targets the only one by default). */
  sourceRoots: number[]
  /** First N items plus every conflict/blocked item (capped). */
  items: OrganizeItemDTO[]
  error?: string
}

export interface FileOpResultDTO {
  batchId: number | null
  done: number
  failed: number
  skipped: number
  state: string
  errors: { path: string; error: string }[]
  label: string
  /** Stopped from the job center before every file was handled (moves only). */
  cancelled: boolean
}

export interface FileOpsBatchDTO {
  id: number
  op: 'rename' | 'move'
  label: string
  template: string | null
  count: number
  state: string
  error: string | null
  createdAt: number
  finishedAt: number | null
  undoneAt: number | null
  applied: number
  canUndo: boolean
  samples: { from: string; to: string }[]
}

export interface ExportInfoDTO {
  count: number
  bytes: number
  offline: number
  raw: number
  video: number
}

export interface ExportResultDTO {
  done: number
  failed: number
  skipped: number
  bytes: number
  dest: string
  cancelled: boolean
  errors: { name: string; error: string }[]
}

export interface BackupDTO {
  name: string
  bytes: number
  createdAt: number
  /** imported: a backup file chosen for restore, copied into the app's backups folder. */
  kind: 'manual' | 'pre-migration' | 'before-restore' | 'imported' | 'other'
  /** Stored in the user-chosen backup folder (otherwise in the app's own backups folder). */
  inCustomFolder: boolean
}

export interface BackupLocationDTO {
  /** Folder new backups are written to right now. */
  path: string
  /** User-chosen folder (null = the app's backups folder). */
  custom: string | null
  /** False when the chosen folder is unreachable (drive not connected): backups go to the app's folder meanwhile. */
  available: boolean
}

export interface RestoreStatusDTO {
  pending: string | null
  last: { ok: boolean; file: string; at: number; savedAs: string | null; error?: string } | null
}

const BackupName = z
  .string()
  .regex(/^catalog-[A-Za-z0-9._-]+\.sqlite$/)
  .max(200)

const PathToken = z.string().min(8).max(64)
/** Renderer localStorage device preferences (theme, accent, UI layout) carried in catalog backups. */
const DevicePrefsSchema = z.record(z.string().min(1).max(120), z.string().max(200_000)).refine((m) => Object.keys(m).length <= 500, 'at most 500 preferences')

export const fileopsMethods = {
  'fileops.renamePreview': def<RenamePreviewDTO>()(
    z.object({ sel: SelectionSchema, options: RenameOptionsSchema, limit: z.number().int().min(1).max(500).optional() }).strict()
  ),
  'fileops.rename': def<FileOpResultDTO>()(z.object({ sel: SelectionSchema, options: RenameOptionsSchema }).strict()),
  'fileops.batches': def<FileOpsBatchDTO[]>()(z.object({ limit: z.number().int().min(1).max(200).optional() }).strict()),
  'fileops.undoBatch': def<FileOpResultDTO>()(z.object({ batchId: Id }).strict()),
  'fileops.organizePreview': def<OrganizePreviewDTO>()(
    z.object({ scope: OrganizeScopeSchema, options: OrganizeOptionsSchema, limit: z.number().int().min(1).max(500).optional() }).strict()
  ),
  /** Runs as the 'organize' job (job center: progress, pause, cancel); resolves when the move finished or stopped. */
  'fileops.organize': def<FileOpResultDTO>()(z.object({ scope: OrganizeScopeSchema, options: OrganizeOptionsSchema }).strict()),
  'fileops.exportInfo': def<ExportInfoDTO>()(z.object({ sel: SelectionSchema }).strict()),
  'fileops.export': def<ExportResultDTO>()(z.object({ sel: SelectionSchema, destToken: z.string().min(1).max(64), options: ExportOptionsSchema }).strict()),
  'fileops.cancelExport': def<void>()(z.object({}).strict()),
  'fileops.backups': def<BackupDTO[]>()(z.object({}).strict()),
  'fileops.backupNow': def<BackupDTO>()(z.object({}).strict()),
  'fileops.deleteBackup': def<void>()(z.object({ name: BackupName }).strict()),
  'fileops.restoreBackup': def<RestoreStatusDTO>()(z.object({ name: BackupName }).strict()),
  'fileops.cancelRestore': def<RestoreStatusDTO>()(z.object({}).strict()),
  'fileops.restoreStatus': def<RestoreStatusDTO>()(z.object({}).strict()),
  'fileops.backupLocation': def<BackupLocationDTO>()(z.object({}).strict()),
  /** Folder picked with `dialog.openFile({ directory: true })`; null token = back to the app's backups folder. */
  'fileops.setBackupLocation': def<BackupLocationDTO>()(z.object({ token: PathToken.nullable() }).strict()),
  /** Validate a backup file from anywhere (file dialog token) and schedule its restore for the next start. */
  'fileops.restoreFromFile': def<RestoreStatusDTO>()(z.object({ token: PathToken }).strict()),
  'fileops.devicePrefs': def<Record<string, string>>()(z.object({}).strict()),
  'fileops.setDevicePrefs': def<void>()(z.object({ prefs: DevicePrefsSchema }).strict())
}
