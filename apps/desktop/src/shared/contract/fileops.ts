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

export interface FileOpResultDTO {
  batchId: number | null
  done: number
  failed: number
  skipped: number
  state: string
  errors: { path: string; error: string }[]
  label: string
}

export interface FileOpsBatchDTO {
  id: number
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
  kind: 'manual' | 'pre-migration' | 'before-restore' | 'other'
}

export interface RestoreStatusDTO {
  pending: string | null
  last: { ok: boolean; file: string; at: number; savedAs: string | null; error?: string } | null
}

const BackupName = z
  .string()
  .regex(/^catalog-[A-Za-z0-9._-]+\.sqlite$/)
  .max(200)

export const fileopsMethods = {
  'fileops.renamePreview': def<RenamePreviewDTO>()(
    z.object({ sel: SelectionSchema, options: RenameOptionsSchema, limit: z.number().int().min(1).max(500).optional() }).strict()
  ),
  'fileops.rename': def<FileOpResultDTO>()(z.object({ sel: SelectionSchema, options: RenameOptionsSchema }).strict()),
  'fileops.batches': def<FileOpsBatchDTO[]>()(z.object({ limit: z.number().int().min(1).max(200).optional() }).strict()),
  'fileops.undoBatch': def<FileOpResultDTO>()(z.object({ batchId: Id }).strict()),
  'fileops.exportInfo': def<ExportInfoDTO>()(z.object({ sel: SelectionSchema }).strict()),
  'fileops.export': def<ExportResultDTO>()(z.object({ sel: SelectionSchema, destToken: z.string().min(1).max(64), options: ExportOptionsSchema }).strict()),
  'fileops.cancelExport': def<void>()(z.object({}).strict()),
  'fileops.backups': def<BackupDTO[]>()(z.object({}).strict()),
  'fileops.backupNow': def<BackupDTO>()(z.object({}).strict()),
  'fileops.deleteBackup': def<void>()(z.object({ name: BackupName }).strict()),
  'fileops.restoreBackup': def<RestoreStatusDTO>()(z.object({ name: BackupName }).strict()),
  'fileops.cancelRestore': def<RestoreStatusDTO>()(z.object({}).strict()),
  'fileops.restoreStatus': def<RestoreStatusDTO>()(z.object({}).strict())
}
