import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportFile, jpegForUpload, type ExportFileParams } from '../src/media/fileops'
import { endExiftool, exiftool } from '../src/media/metadata'

const FIXTURE = resolve(__dirname, '../.cache/fixtures/library/trip-italy/STS067-S-002.jpg')
let dir: string
let src: string
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
let srcHash = ''

const params = (out: string, over: Partial<ExportFileParams>): ExportFileParams => ({
  input: { path: src, ext: 'jpg', mt: 'image' },
  sidecar: null,
  out: join(dir, out),
  sidecarOut: null,
  mode: 'jpeg',
  longEdge: 800,
  quality: 80,
  metadata: 'all',
  catalog: { rating: 4, label: 'green', title: 'Florence', caption: 'Crew portrait', keywords: ['Italy', 'Crew'], hierarchical: ['Places|Italy'] },
  ...over
})

const gpsKeys = (t: object) => Object.keys(t).filter((k) => /^GPS/i.test(k))

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ck-export-'))
  src = join(dir, 'source.jpg')
  copyFileSync(FIXTURE, src)
  srcHash = sha(src)
})
afterAll(async () => {
  await endExiftool()
  rmSync(dir, { recursive: true, force: true })
})

describe('export option handling', () => {
  it('fixture carries GPS and camera metadata', async () => {
    const t = await exiftool().read(src)
    expect(t.GPSLatitude).toBeTypeOf('number')
    expect(t.Model).toBeTruthy()
  })

  it('JPEG + all metadata: resized, metadata and catalog fields copied, GPS kept', async () => {
    const r = await exportFile(params('all.jpg', {}))
    expect(Math.max(r.w ?? 0, r.h ?? 0)).toBeLessThanOrEqual(800)
    const t = await exiftool().read(join(dir, 'all.jpg'))
    expect(t.GPSLatitude).toBeTypeOf('number')
    expect(t.Model).toBeTruthy()
    expect(t.Rating).toBe(4)
    expect(t.Subject).toEqual(['Italy', 'Crew'])
    expect(t.Title).toBe('Florence')
    expect(t.Description).toBe('Crew portrait')
    expect(t.HierarchicalSubject).toEqual(['Places|Italy'])
    expect(t.Orientation).toBeUndefined()
  })

  it('JPEG + strip GPS: no location tags left, other metadata kept', async () => {
    await exportFile(params('nogps.jpg', { metadata: 'strip_gps' }))
    const t = await exiftool().read(join(dir, 'nogps.jpg'))
    expect(gpsKeys(t)).toEqual([])
    expect(t.Model).toBeTruthy()
    expect(t.Subject).toEqual(['Italy', 'Crew'])
  })

  it('JPEG + no metadata: nothing personal survives', async () => {
    await exportFile(params('none.jpg', { metadata: 'none' }))
    const t = await exiftool().read(join(dir, 'none.jpg'))
    expect(gpsKeys(t)).toEqual([])
    expect(t.Make).toBeUndefined()
    expect(t.Model).toBeUndefined()
    expect(t.Rating).toBeUndefined()
    expect(t.Subject).toBeUndefined()
  })

  it('original + all: byte-exact copy', async () => {
    const r = await exportFile(params('orig.jpg', { mode: 'original' }))
    expect(sha(join(dir, 'orig.jpg'))).toBe(srcHash)
    expect(r.bytes).toBe(readFileSync(src).length)
  })

  it('original + strip GPS: copy without GPS, original untouched', async () => {
    await exportFile(params('orig-nogps.jpg', { mode: 'original', metadata: 'strip_gps' }))
    const t = await exiftool().read(join(dir, 'orig-nogps.jpg'))
    expect(gpsKeys(t)).toEqual([])
    expect(t.Model).toBeTruthy()
    expect(sha(src)).toBe(srcHash)
    expect((await exiftool().read(src)).GPSLatitude).toBeTypeOf('number')
  })

  it('original + none: metadata removed from the copy', async () => {
    await exportFile(params('orig-none.jpg', { mode: 'original', metadata: 'none' }))
    const t = await exiftool().read(join(dir, 'orig-none.jpg'))
    expect(gpsKeys(t)).toEqual([])
    expect(t.Make).toBeUndefined()
  })

  it('never overwrites an existing file and leaves it intact', async () => {
    const out = join(dir, 'exists.jpg')
    writeFileSync(out, 'keep me')
    await expect(exportFile(params('exists.jpg', {}))).rejects.toThrow()
    await expect(exportFile(params('exists.jpg', { mode: 'original' }))).rejects.toThrow()
    expect(readFileSync(out, 'utf8')).toBe('keep me')
  })

  it('LLM upload image is ≤1024 px with all metadata stripped', async () => {
    const r = await jpegForUpload({ input: { path: src, ext: 'jpg', mt: 'image' }, maxEdge: 4000, quality: 85 })
    expect(Math.max(r.w, r.h)).toBeLessThanOrEqual(1024)
    const meta = await sharp(Buffer.from(r.data)).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.exif).toBeUndefined()
    expect(meta.xmp).toBeUndefined()
    expect(meta.icc).toBeUndefined()
    const out = join(dir, 'upload.jpg')
    writeFileSync(out, r.data)
    const t = await exiftool().read(out)
    expect(gpsKeys(t)).toEqual([])
    expect(t.Model).toBeUndefined()
  })
})
