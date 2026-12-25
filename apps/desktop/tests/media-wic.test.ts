import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analysisWithInfo, writeFull, type DecodeInput, type RgbImage } from '../src/media/decode'
import { closeWic, wicImage } from '../src/media/wic'
import { cleanupTmp } from '../src/media/sources'

/**
 * HEIC and other stills through Windows' own codecs (ck-wic). The HEIC files in tests/fixtures/heic were made for this
 * test: 1200×800, left half red, right half blue, a green square in the top left corner. A Windows without the HEIF and
 * HEVC extensions (CI servers) can only run the parts that need no HEVC.
 */

const APP = resolve(__dirname, '..')
const FX = join(__dirname, 'fixtures/heic')
const ready = process.platform === 'win32' && existsSync(join(APP, 'resources/bin/ck-wic.exe'))

const RED = [223, 31, 31]
const BLUE = [32, 63, 224]
const GREEN = [32, 192, 64]

const input = (path: string, rotation = 0): DecodeInput => ({ path, ext: path.split('.').pop()!, mt: 'image', rotation })

function expectAt(a: RgbImage, x: number, y: number, rgb: number[], tolerance = 4): void {
  const i = (Math.round(y * a.h) * a.w + Math.round(x * a.w)) * 3
  const got = [...a.data.subarray(i, i + 3)]
  for (const [c, v] of got.entries()) expect(Math.abs(v - rgb[c]), `at ${x},${y}: ${got} instead of ${rgb}`).toBeLessThanOrEqual(tolerance)
}

describe.skipIf(!ready)('stills through Windows codecs', () => {
  let dir = ''
  let hevc = false
  const before = process.env.CK_RESOURCES
  beforeAll(async () => {
    process.env.CK_RESOURCES = join(APP, 'resources')
    dir = mkdtempSync(join(tmpdir(), 'ck-wic-'))
    hevc = await wicImage(join(FX, 'plain.heic'), 64).then(Boolean, () => false)
  })
  afterAll(() => {
    closeWic()
    cleanupTmp()
    if (before === undefined) delete process.env.CK_RESOURCES
    else process.env.CK_RESOURCES = before
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('opens a HEIC photo, at full size and scaled down', async (ctx) => {
    if (!hevc) ctx.skip()
    const { a, info } = await analysisWithInfo(input(join(FX, 'plain.heic')), 600)
    expect(info).toMatchObject({ decoder: 'wic', width: 1200, height: 800, frameCount: 1 })
    expect([a.w, a.h]).toEqual([600, 400])
    expectAt(a, 0.05, 0.05, GREEN)
    expectAt(a, 0.3, 0.8, RED)
    expectAt(a, 0.8, 0.8, BLUE)
    const out = join(dir, 'full.jpg')
    expect(await writeFull(input(join(FX, 'plain.heic')), out)).toMatchObject({ w: 1200, h: 800, decoder: 'wic', capped: false })
    expect(await sharp(out).metadata()).toMatchObject({ format: 'jpeg', width: 1200, height: 800 })
  })

  it('turns a photo taken upright once, although the file states its rotation twice', async (ctx) => {
    if (!hevc) ctx.skip()
    const { a, info } = await analysisWithInfo(input(join(FX, 'sideways.heic')), 1280)
    expect([info.width, info.height, a.w, a.h]).toEqual([800, 1200, 800, 1200])
    expectAt(a, 0.95, 0.05, GREEN)
    expectAt(a, 0.1, 0.1, RED)
    expectAt(a, 0.5, 0.9, BLUE)
    // Photo › Rotate goes on top.
    const turned = await analysisWithInfo(input(join(FX, 'sideways.heic'), 90), 1280)
    expect([turned.info.width, turned.info.height, turned.a.w, turned.a.h]).toEqual([1200, 800, 1200, 800])
    expectAt(turned.a, 0.95, 0.95, GREEN)
  })

  it('applies mirroring, and converts Display P3 to sRGB', async (ctx) => {
    if (!hevc) ctx.skip()
    const mirrored = (await analysisWithInfo(input(join(FX, 'mirrored.heic')), 1280)).a
    expectAt(mirrored, 0.05, 0.95, GREEN)
    expectAt(mirrored, 0.05, 0.05, RED)
    // Stored (207, 11, 33) and (45, 218, 67) in Display P3.
    const p3 = (await analysisWithInfo(input(join(FX, 'display-p3.heic')), 1280)).a
    expectAt(p3, 0.3, 0.8, [227, 0, 26])
    expectAt(p3, 0.05, 0.05, [0, 222, 25])
  })

  it('decodes several photos at once', async (ctx) => {
    if (!hevc) ctx.skip()
    const all = await Promise.all(Array.from({ length: 12 }, () => analysisWithInfo(input(join(FX, 'plain.heic')), 300)))
    for (const { a } of all) expectAt(a, 0.8, 0.8, BLUE)
  })

  it('reads a BMP, also from a long path with other letters', async () => {
    // 2×1 pixels, 24 bit: red, blue.
    const bmp = Buffer.from(
      '424d3e000000000000003600000028000000020000000100000001001800000000000800000000000000000000000000000000000000' + '0000ff' + 'ff0000' + '0000',
      'hex'
    )
    const deep = join(dir, ...Array.from({ length: 6 }, (_, i) => `${i}-${'ığüşöç'.repeat(8)}`))
    mkdirSync(deep, { recursive: true })
    const path = join(deep, 'çizim.bmp')
    expect(path.length).toBeGreaterThan(260)
    writeFileSync(path, bmp)
    const { a, info } = await analysisWithInfo(input(path), 1280)
    expect(info).toMatchObject({ decoder: 'wic', width: 2, height: 1 })
    expect([...a.data]).toEqual([255, 0, 0, 0, 0, 255])
  })

  it('reports files that are not pictures as unsupported and goes on', async () => {
    const fake = join(dir, 'fake.heic')
    writeFileSync(fake, 'not a picture')
    await expect(analysisWithInfo(input(fake), 1280)).rejects.toThrow(/heic/)
    const broken = join(dir, 'broken.heic')
    copyFileSync(join(FX, 'plain.heic'), broken)
    writeFileSync(broken, Buffer.alloc(900, 1))
    await expect(analysisWithInfo(input(broken), 1280)).rejects.toThrow(/heic/)
    expect(await wicImage(join(dir, 'missing.heic'), 64)).toBeNull()
  })
})
