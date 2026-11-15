import { mediaTypeOf, stemOf } from '@shared/formats'
import { nameKey } from '../util'

/**
 * RAW+JPEG pairing (BRW-12): primary files in the same folder with the same stem (case-insensitive, NFC), exactly
 * one RAW and exactly one JPEG/HEIC still. XMP sidecars and Live Photo motion files are not primary files, so they
 * never take part. Ambiguous stems (two RAWs, or a JPEG and a HEIC) stay unpaired: guessing would hide a photo.
 */

export interface PairFile {
  photoId: number
  folderId: number
  name: string
  ext: string
}

export interface RawJpegPair {
  raw: number
  still: number
}

const STILL: Record<string, true> = { jpg: true, jpeg: true, jpe: true, heic: true, heif: true, hif: true }

export const isPairStill = (ext: string): boolean => STILL[ext.toLowerCase()] === true

export function pairRawJpeg(files: Iterable<PairFile>): RawJpegPair[] {
  const groups = new Map<string, { raws: number[]; stills: number[] }>()
  for (const f of files) {
    const ext = f.ext.toLowerCase()
    const raw = mediaTypeOf(ext) === 'raw'
    if (!raw && !STILL[ext]) continue
    const key = `${f.folderId}\u0000${nameKey(stemOf(f.name))}`
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { raws: [], stills: [] }))
    ;(raw ? g.raws : g.stills).push(f.photoId)
  }
  const out: RawJpegPair[] = []
  for (const g of groups.values()) {
    if (g.raws.length !== 1 || g.stills.length !== 1 || g.raws[0] === g.stills[0]) continue
    out.push({ raw: g.raws[0], still: g.stills[0] })
  }
  return out.sort((a, b) => a.still - b.still)
}
