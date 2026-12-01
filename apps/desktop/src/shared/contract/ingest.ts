import { z } from 'zod'
import { def } from './def'

/**
 * Import from a memory card, camera or any folder (File › Import from Card or Folder…): copies photos and videos into a
 * destination folder (dated subfolders, optional new names), skips what the library or the destination already has,
 * optionally writes a second copy to a backup folder, then catalogs the destination. The source is only read.
 * Paths never come from the renderer: a session holds the folders picked in native dialogs (tokens).
 */

const Token = z.string().min(8).max(64)

export const IngestOptionsSchema = z
  .object({
    /** Subfolders under the destination (organize template, e.g. `{date:YYYY}/{date:YYYY-MM-DD}`); empty = none. */
    folders: z.string().max(300).default('{date:YYYY}/{date:YYYY-MM-DD}'),
    /** New file names (rename template, e.g. `{date:YYYYMMDD}-{seq:4}`); null keeps the camera's names. */
    rename: z.string().min(1).max(300).nullable().default(null),
    /** Leave out files the library already has (same name and size) or the destination already holds. */
    skipDuplicates: z.boolean().default(true),
    /** Eject the card when the import has finished without errors (renderer asks main). */
    eject: z.boolean().default(true)
  })
  .strict()
export type IngestOptions = z.output<typeof IngestOptionsSchema>

export interface IngestSessionDTO {
  sessionId: string
  /** Display paths (they grant nothing). */
  source: string
  sourceName: string
  dest: string | null
  backup: string | null
  /** The destination is (inside) a library folder already; otherwise it is added as one after the import. */
  destInLibrary: boolean
}

export interface IngestPreviewDTO {
  /** Photos and videos found on the source. */
  files: number
  bytes: number
  /** To be copied (after duplicates are left out). */
  toCopy: number
  copyBytes: number
  /** Already in the library (same name and size). */
  inLibrary: number
  /** Already at the destination (same name and size). */
  atDest: number
  raw: number
  video: number
  /** Distinct destination folders. */
  folders: number
  firstTaken: number | null
  lastTaken: number | null
  /** First planned copies (source path relative to the card → destination path relative to the destination). */
  sample: { from: string; to: string }[]
  /** Template problem, if any (nothing can be imported until fixed). */
  templateError: string | null
}

export interface IngestResultDTO {
  copied: number
  skipped: number
  failed: number
  bytes: number
  backedUp: number
  cancelled: boolean
  dest: string
  errors: { name: string; error: string }[]
}

export const ingestMethods = {
  /** Start a session for a source folder/card (token from a dialog or main's card list); the destination defaults to the last one used. */
  'ingest.open': def<IngestSessionDTO>()(z.object({ sourceToken: Token }).strict()),
  'ingest.setDest': def<IngestSessionDTO>()(z.object({ sessionId: z.string().max(64), token: Token }).strict()),
  /** Second copy of every imported file under the same subfolders (null = none). */
  'ingest.setBackup': def<IngestSessionDTO>()(z.object({ sessionId: z.string().max(64), token: Token.nullable() }).strict()),
  /** Reads the source (dates and cameras are cached for the session) and plans the copies. */
  'ingest.preview': def<IngestPreviewDTO>()(z.object({ sessionId: z.string().max(64), options: IngestOptionsSchema }).strict()),
  'ingest.run': def<IngestResultDTO>()(z.object({ sessionId: z.string().max(64), options: IngestOptionsSchema }).strict()),
  'ingest.cancel': def<void>()(z.object({}).strict()),
  'ingest.close': def<void>()(z.object({ sessionId: z.string().max(64) }).strict())
}
