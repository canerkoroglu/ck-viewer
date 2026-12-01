import type { MediaType } from '@shared/types'
import { nameKey } from '../util'
import { joinName, parseTemplate, planNames, renderFolders, renderStem, splitName, type PlanInput } from '../fileops/template'

/** Import from a card/folder — pure planning: where each file goes, and what is left out as a duplicate. */

export interface SourceFile {
  path: string
  /** Path relative to the source (display, POSIX separators). */
  rel: string
  name: string
  size: number
  mtimeMs: number
  mt: MediaType
  /** Capture time, wall-clock "as if UTC" ms (like photos.taken_local); null until read / when unknown. */
  taken: number | null
  make: string | null
  model: string | null
}

export interface PlanOptions {
  folders: string
  rename: string | null
  skipDuplicates: boolean
}

export type CopyStatus = 'copy' | 'inLibrary' | 'atDest'

export interface PlannedCopy {
  file: SourceFile
  /** Destination subfolder, POSIX, '' = the destination itself. */
  folder: string
  name: string
  status: CopyStatus
}

export interface PlanEnv {
  /** The library has a primary file with this name (any case) and size. */
  inLibrary(name: string, size: number): boolean
  /** Names (folded) → size of what a destination subfolder already holds (empty when it does not exist). */
  destNames(folder: string): Map<string, number>
}

/** File modification time as wall-clock "as if UTC" ms in this Mac's time zone. */
export const localWall = (ms: number): number => ms - new Date(ms).getTimezoneOffset() * 60_000

const when = (f: SourceFile) => f.taken ?? localWall(f.mtimeMs)

/**
 * Plans the copies (throws TemplateError for a bad template). Files are taken in capture order; `{seq}` counts shots,
 * so a RAW and its JPEG (same folder and stem on the card) get the same number and stay a pair.
 */
export function planIngest(files: SourceFile[], opts: PlanOptions, env: PlanEnv): PlannedCopy[] {
  const folderParts = opts.folders.trim() ? parseTemplate(opts.folders) : null
  const nameParts = opts.rename ? parseTemplate(opts.rename) : null
  const sorted = [...files].sort((a, b) => when(a) - when(b) || a.rel.localeCompare(b.rel))
  const shot = new Map<string, number>()
  const items: { file: SourceFile; folder: string; stem: string; ext: string; status: CopyStatus }[] = []
  for (const f of sorted) {
    const { stem, ext } = splitName(f.name)
    const key = nameKey(`${f.rel.slice(0, f.rel.length - f.name.length)}${stem}`)
    if (!shot.has(key)) shot.set(key, shot.size + 1)
    const ctx = { stem, ext, taken: when(f), camera: f.model, make: f.make, rating: 0, city: null, seq: shot.get(key)! }
    const folder = folderParts ? renderFolders(folderParts, ctx).join('/') : ''
    const newStem = nameParts ? renderStem(nameParts, ctx) : stem
    let status: CopyStatus = 'copy'
    if (opts.skipDuplicates) {
      const there = env.destNames(folder)
      if (env.inLibrary(f.name, f.size)) status = 'inLibrary'
      else if (there.get(nameKey(f.name)) === f.size || there.get(nameKey(joinName(newStem, ext))) === f.size) status = 'atDest'
    }
    items.push({ file: f, folder, stem: newStem, ext, status })
  }
  // Names inside each destination folder: existing files (and earlier copies) are never overwritten — suffixes instead.
  const toCopy = items.map((it, i) => ({ it, i })).filter(({ it }) => it.status === 'copy')
  const inputs: PlanInput[] = toCopy.map(({ it, i }) => ({ key: i, folder: it.folder, from: '\u0000', desiredStem: it.stem, ext: it.ext, sidecars: [] }))
  const names = new Map<number, string>()
  for (const p of planNames(inputs, (folder) => env.destNames(String(folder)).keys(), { onConflict: 'suffix' })) names.set(p.key, p.to)
  return items.map((it, i) => ({ file: it.file, folder: it.folder, name: names.get(i) ?? joinName(it.stem, it.ext), status: it.status }))
}
