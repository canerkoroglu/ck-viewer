import { LIVE_STILL, mediaTypeOf, stemOf } from '@shared/formats'
import type { MediaType } from '@shared/types'

/**
 * Pure scan planning (no fs, no SQL): diffing a folder listing against the catalog, move matching,
 * Live Photo still selection and sidecar ownership. I/O lives in walk.ts / queries.ts / register.ts.
 */

export interface ScanStats {
  added: number
  updated: number
  moved: number
  missing: number
  folders: number
}

export interface FoundFile {
  folderId: number
  relPath: string
  name: string
  ext: string
  mt: MediaType | 'sidecar'
  size: number
  mtimeMs: number
  ctimeMs: number
  inode: string
}

export interface ExifThumb {
  jpeg: Uint8Array
  orientation: number
}

export interface Fingerprint {
  quickHash: Buffer
  thumb: ExifThumb | null
}

export type Fingerprinted = FoundFile & Fingerprint

/** Catalogued file of a folder (`files` row) the listing is diffed against. */
export interface ExistingFile {
  id: number
  size: number
  mtime_ms: number
  status: string
  photo_id: number | null
  role: string
  name: string
}

/** Present primary file that was not seen by this scan: a move source or missing. */
export interface MissingFile {
  id: number
  size: number
  quick_hash: Buffer | null
  photo_id: number | null
}

/** Primary file with a photo, as candidate owner of an `.xmp` sidecar. */
export interface PrimaryFile {
  name: string
  photo_id: number
  ext: string
}

/** A Live Photo motion file (same-stem `.mov`/`.mp4` next to a still) and the still's file name. */
export interface Motion {
  file: FoundFile
  still: string
}

/** Without ContentIdentifiers, only short clips pair by name (Live motion parts are ~3 s, a few MB). */
const MAX_ANONYMOUS_MOTION_BYTES = 40 * 1024 * 1024
/** Preferred still when several share a stem (HEIC Live Photo + JPEG export). */
const STILL_RANK: Record<string, number> = { heic: 0, heif: 0, hif: 0, jpg: 1, jpeg: 1, dng: 2 }

/** Whether a sub-folder is walked: always on full scans; on partial scans only new folders or those below a requested one. */
export function shouldWalk(childRel: string, partial: boolean, known: Set<string>, folders: string[] | undefined): boolean {
  return !partial || !known.has(childRel) || !!folders?.some((f) => childRel.startsWith(f + '/'))
}

export interface FolderPlan {
  sidecars: FoundFile[]
  /** Ids of catalogued files whose (size, mtime) did not change. */
  unchanged: number[]
  /** Content changed: refresh the fingerprint, keep user data. */
  changed: { file: FoundFile; ex: ExistingFile }[]
  /** New (or formerly motion-part) files to fingerprint and register. */
  toFingerprint: FoundFile[]
}

/** Diff one folder's listing against its catalogued files. Paired Live motion files are handled separately. */
export function planFolder(found: (FoundFile | null)[], existing: Map<string, ExistingFile>, motionNames: Set<string>): FolderPlan {
  const plan: FolderPlan = { sidecars: [], unchanged: [], changed: [], toFingerprint: [] }
  for (const f of found) {
    if (!f) continue
    if (f.mt === 'sidecar') {
      plan.sidecars.push(f)
      continue
    }
    if (motionNames.has(f.name)) continue
    const ex = existing.get(f.name)
    // A former Live Photo motion part whose still is gone: catalogue it as a video of its own.
    if (ex?.role === 'sidecar_other') plan.toFingerprint.push(f)
    else if (ex && ex.size === f.size && ex.mtime_ms === f.mtimeMs) plan.unchanged.push(ex.id)
    else if (ex) plan.changed.push({ file: f, ex })
    else plan.toFingerprint.push(f)
  }
  return plan
}

const sigOf = (size: number, quickHash: Buffer): string => `${size}:${quickHash.toString('hex')}`

/**
 * Move detection: a new file whose (size, quick_hash) matches exactly one candidate (missing, vanished or unseen
 * file) is that file moved/renamed. Ambiguous signatures (several candidates, or several new files sharing one,
 * e.g. identical copies) relink nothing: those files stay new.
 */
export function matchMoves(fresh: Fingerprinted[], missing: MissingFile[]): { moves: { file: Fingerprinted; id: number }[]; stillNew: Fingerprinted[] } {
  const bySig = new Map<string, MissingFile[]>()
  for (const m of missing) {
    if (!m.quick_hash) continue
    const k = sigOf(m.size, m.quick_hash)
    const arr = bySig.get(k) ?? []
    if (!arr.some((x) => x.id === m.id)) arr.push(m)
    bySig.set(k, arr)
  }
  const freshPerSig = new Map<string, number>()
  for (const f of fresh) {
    const k = sigOf(f.size, f.quickHash)
    freshPerSig.set(k, (freshPerSig.get(k) ?? 0) + 1)
  }
  const moves: { file: Fingerprinted; id: number }[] = []
  const stillNew: Fingerprinted[] = []
  for (const f of fresh) {
    const k = sigOf(f.size, f.quickHash)
    const cands = bySig.get(k)
    if (cands?.length === 1 && freshPerSig.get(k) === 1) moves.push({ file: f, id: cands[0].id })
    else stillNew.push(f)
  }
  return { moves, stillNew }
}

/** Best Live Photo still per lower-cased stem (HEIC over JPEG over DNG). */
export function stillsByStem(found: (FoundFile | null)[]): Map<string, FoundFile> {
  const stills = new Map<string, FoundFile>()
  for (const f of found) {
    if (!f || !LIVE_STILL[f.ext]) continue
    const k = stemOf(f.name).toLowerCase()
    const cur = stills.get(k)
    if (!cur || STILL_RANK[f.ext] < STILL_RANK[cur.ext]) stills.set(k, f)
  }
  return stills
}

/** Pairing verdict: matching ContentIdentifiers when both carry one, otherwise only short clips pair by name. */
export function isLiveMotion(stillId: string | null, motionId: string | null, motionSize: number): boolean {
  return stillId && motionId ? stillId === motionId : motionSize <= MAX_ANONYMOUS_MOTION_BYTES
}

/** `name.xmp` belongs to the RAW when RAW+JPEG share a stem; `name.ext.xmp` to that exact file. Returns the owner lookup. */
export function sidecarOwners(primaries: PrimaryFile[]): (sidecarName: string) => PrimaryFile | undefined {
  const byName = new Map(primaries.map((p) => [p.name.toLowerCase(), p]))
  const byStem = new Map<string, PrimaryFile>()
  for (const p of primaries) {
    const k = stemOf(p.name).toLowerCase()
    const cur = byStem.get(k)
    if (!cur || mediaTypeOf(p.ext) === 'raw') byStem.set(k, p)
  }
  return (sidecarName) => {
    const stem = stemOf(sidecarName).toLowerCase()
    return byName.get(stem) ?? byStem.get(stem)
  }
}

/** Initial capture time guess before EXIF: the file mtime as local wall-clock ms. */
export function takenLocalOf(mtimeMs: number): number {
  return mtimeMs - new Date(mtimeMs).getTimezoneOffset() * 60000
}
