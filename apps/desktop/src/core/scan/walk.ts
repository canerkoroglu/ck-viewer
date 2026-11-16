import { opendir, lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { createXXHash128, type IHasher } from 'hash-wasm'
import { extOf, mediaTypeOf } from '@shared/formats'
import { extractExifThumb } from '@shared/exif-thumb'
import type { Fingerprint, FoundFile } from './plan'
import type { PathFilter } from './patterns'

/** File-system side of the scanner: directory listing, lstat, xxh3-128 quick fingerprint (+ embedded EXIF thumbnail). */

const HEAD = 64 * 1024
const RAW_HEAD = 512 * 1024
const STAT_CONCURRENCY = 32

let hasher: IHasher | null = null

/** Hash of (size, first 64 KiB, last 64 KiB); reads a larger head when an embedded thumbnail is wanted from a RAW. */
export async function fingerprint(path: string, size: number, wantThumb: boolean, isRaw: boolean): Promise<Fingerprint> {
  const fh = await open(path, 'r')
  try {
    const headLen = Math.min(size, wantThumb && isRaw ? RAW_HEAD : HEAD)
    const head = Buffer.allocUnsafe(headLen)
    await fh.read(head, 0, headLen, 0)
    let tail: Buffer | null = null
    if (size > HEAD * 2) {
      tail = Buffer.allocUnsafe(HEAD)
      await fh.read(tail, 0, HEAD, size - HEAD)
    }
    hasher ??= await createXXHash128()
    hasher.init()
    const sz = Buffer.alloc(8)
    sz.writeBigUInt64LE(BigInt(size))
    hasher.update(sz)
    hasher.update(head.subarray(0, Math.min(HEAD, headLen)))
    if (tail) hasher.update(tail)
    const quickHash = Buffer.from(hasher.digest('binary'))
    const thumb = wantThumb ? extractExifThumb(head) : null
    return { quickHash, thumb }
  } finally {
    await fh.close()
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    })
  )
  return out
}

/**
 * Walkable sub-directories and media/sidecar file names of the folder at `rel` (include/exclude patterns applied,
 * AppleDouble files skipped). Throws when unreadable.
 */
export async function listFolder(abs: string, rel: string, filter: PathFilter): Promise<{ subdirs: string[]; files: string[] }> {
  const subdirs: string[] = []
  const files: string[] = []
  const dir = await opendir(abs, { bufferSize: 256 })
  for await (const ent of dir) {
    const childRel = rel ? `${rel}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      if (filter.walkDir(childRel)) subdirs.push(ent.name)
    } else if (ent.isFile() && !ent.name.startsWith('._')) {
      const ext = extOf(ent.name)
      if ((mediaTypeOf(ext) || ext === 'xmp') && filter.takeFile(childRel, ext === 'xmp')) files.push(ent.name)
    }
  }
  return { subdirs, files }
}

/** lstat every listed file; null for files that vanished in between. */
export function statFiles(abs: string, folderId: number, relPath: string, names: string[]): Promise<(FoundFile | null)[]> {
  return mapLimit(names, STAT_CONCURRENCY, async (name): Promise<FoundFile | null> => {
    try {
      const s = await lstat(join(abs, name), { bigint: true })
      const ext = extOf(name)
      return {
        folderId,
        relPath,
        name,
        ext,
        mt: ext === 'xmp' ? 'sidecar' : mediaTypeOf(ext)!,
        size: Number(s.size),
        mtimeMs: Number(s.mtimeNs / 1000000n),
        ctimeMs: Number(s.ctimeNs / 1000000n),
        inode: s.ino.toString()
      }
    } catch {
      // Deleted/renamed between readdir and lstat (or unreadable): the next scan sees the current state.
      return null
    }
  })
}
