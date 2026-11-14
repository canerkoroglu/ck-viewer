import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { ExifTool } from 'exiftool-vendored'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractExifThumb } from '@shared/exif-thumb'

describe('extractExifThumb', () => {
  it('returns the embedded IFD1 JPEG and IFD0 orientation from a file head', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ck-exif-'))
    const et = new ExifTool({ maxProcs: 1 })
    try {
      const main = join(dir, 'main.jpg')
      const thumb = join(dir, 'thumb.jpg')
      await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#3366aa' } })
        .jpeg()
        .toFile(main)
      // Noise keeps the thumbnail above the extractor's 1 KiB sanity floor, like real camera thumbnails.
      const noise = Buffer.from(Array.from({ length: 160 * 120 * 3 }, (_, i) => (i * 7919) % 251))
      await sharp(noise, { raw: { width: 160, height: 120, channels: 3 } })
        .jpeg({ quality: 90 })
        .toFile(thumb)
      await et.write(main, { Orientation: 6 }, { writeArgs: ['-overwrite_original', '-n', `-ThumbnailImage<=${thumb}`] })
      const head = new Uint8Array(readFileSync(main).subarray(0, 64 * 1024))
      const r = extractExifThumb(head)
      expect(r).not.toBeNull()
      expect(r!.orientation).toBe(6)
      const meta = await sharp(Buffer.from(r!.jpeg)).metadata()
      expect(meta.width).toBe(160)
      expect(meta.height).toBe(120)
    } finally {
      await et.end()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30000)

  it('returns null for files without EXIF thumbnails and for garbage', async () => {
    const plain = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } })
      .jpeg()
      .toBuffer()
    expect(extractExifThumb(new Uint8Array(plain))).toBeNull()
    expect(extractExifThumb(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))).toBeNull()
  })
})
