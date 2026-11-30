import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analysisWithInfo, encodeTier, writeFull, writePreview, type DecodeInput } from '../src/media/decode'
import { closeImageio, imageio } from '../src/media/imageio'
import { mediaTypeOf } from '@shared/formats'
import { sensorRawDecodeWorks } from './raw-probe'

/**
 * Media compatibility through the compiled ck-imageio helper (pure Node, no Electron):
 * every fixture decodes to a correctly oriented thumbnail/analysis image, RAW renders at sensor size from the
 * sensor data (not the embedded preview), video posters + Chromium playability, and the H.264 proxy plays natively.
 * Fixtures: `node scripts/make-media-fixtures.mjs`; helper: `node scripts/build-imageio.mjs`.
 */

const APP = resolve(__dirname, '..')
const BIN = join(APP, 'resources/bin/ck-imageio')
const FX = join(APP, '.cache/fixtures/media')
const ready = process.platform === 'darwin' && existsSync(BIN) && existsSync(join(FX, 'raw'))
/** CIRAWFilter needs a GPU; virtualized CI runners only get the embedded preview. */
const sensorRaw = ready && sensorRawDecodeWorks(BIN, join(FX, 'raw/fuji-xt20.RAF'))

/** Sensor sizes reported by the RAW engine (raw.pixls.us samples pinned in make-media-fixtures.mjs). */
const SENSOR: Record<string, [number, number]> = {
  'fuji-xt20.RAF': [6000, 4000],
  'canon-eosrp.CR3': [6240, 4160],
  'canon-200d.CR2': [6000, 4000],
  'nikon-d3500.NEF': [6000, 4000],
  'pentax-kx.DNG': [4288, 2848]
}

const input = (path: string): DecodeInput => {
  const ext = path.split('.').pop()!.toLowerCase()
  return { path, ext, mt: mediaTypeOf(ext)! }
}

/** Mean absolute difference of two equally sized RGB buffers (0–255). */
function meanDiff(a: Uint8Array, b: Uint8Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length
}

let out = ''
beforeAll(() => {
  process.env.CK_IMAGEIO = BIN
  out = mkdtempSync(join(tmpdir(), 'ck-media-test-'))
})
afterAll(() => closeImageio())

describe.skipIf(!ready)('media decode via ck-imageio', () => {
  it('decodes every image fixture with the expected engine and a plausible oriented analysis image', async () => {
    const dir = join(FX, 'images')
    for (const name of readdirSync(dir)) {
      const { a, info } = await analysisWithInfo(input(join(dir, name)), 1280)
      expect(a.data.length, name).toBe(a.w * a.h * 3)
      expect(Math.max(a.w, a.h), name).toBeLessThanOrEqual(1280)
      expect(Math.min(a.w, a.h), name).toBeGreaterThanOrEqual(name === 'animated.gif' ? 200 : 256)
      expect(info.decoder, name).toBe(name === 'animated.gif' ? 'sharp' : 'imageio')
      if (info.width && info.height) expect(Math.abs(a.w / a.h - info.width / info.height), name).toBeLessThan(0.02)
      const t = await encodeTier(a, 320)
      expect(t.mime).toBe('image/webp')
      expect(Math.max(t.w, t.h)).toBe(Math.min(320, Math.max(a.w, a.h)))
    }
  }, 120_000)

  it('applies EXIF orientation for HEIC (o6 ⇒ portrait, pixels match the source rotated 90° CW)', async () => {
    const { a } = await analysisWithInfo(input(join(FX, 'images/rotated-o6.heic')), 400)
    expect(a.h).toBeGreaterThan(a.w)
    const ref = await sharp(join(FX, '.tool/source.jpg')).rotate(90).resize(a.w, a.h, { fit: 'fill' }).removeAlpha().raw().toBuffer()
    const wrong = await sharp(join(FX, '.tool/source.jpg')).rotate(270).resize(a.w, a.h, { fit: 'fill' }).removeAlpha().raw().toBuffer()
    expect(meanDiff(a.data, ref)).toBeLessThan(12)
    expect(meanDiff(a.data, wrong)).toBeGreaterThan(meanDiff(a.data, ref) * 2)
  }, 60_000)

  it('counts animation frames and reports HEIC/AVIF full size', async () => {
    const gif = await analysisWithInfo(input(join(FX, 'images/animated.gif')), 320)
    expect(gif.info.frameCount).toBe(6)
    const heic = await analysisWithInfo(input(join(FX, 'images/photo.heic')), 320)
    expect([heic.info.width, heic.info.height]).toEqual([1600, 1200])
  }, 60_000)

  it.skipIf(!sensorRaw)(
    'renders RAW from sensor data: Fuji X-Trans RAF, Canon CR3/CR2, Nikon NEF, DNG',
    async () => {
      for (const [name, [sw, sh]] of Object.entries(SENSOR)) {
        const path = join(FX, 'raw', name)
        const { a, info } = await analysisWithInfo(input(path), 1280)
        expect(info.decoder, name).toBe('raw')
        expect([info.width, info.height], name).toEqual([sw, sh])
        expect(Math.max(a.w, a.h), name).toBe(1280)
        // Not a flat/black frame: real image content.
        const stats = await sharp(Buffer.from(a.data), { raw: { width: a.w, height: a.h, channels: 3 } }).stats()
        expect(stats.channels[1].stdev, name).toBeGreaterThan(10)
      }
    },
    180_000
  )

  it.skipIf(!sensorRaw)(
    'full-resolution RAW render ≈ sensor size (larger than the embedded preview), preview capped at 2560',
    async () => {
      const path = join(FX, 'raw/fuji-xt20.RAF')
      const full = await writeFull(input(path), join(out, 'full.jpg'))
      expect(full.decoder).toBe('raw')
      expect(full.capped).toBe(false)
      const m = await sharp(join(out, 'full.jpg')).metadata()
      expect([m.width, m.height]).toEqual([6000, 4000])
      expect(m.format).toBe('jpeg')
      const prev = await writePreview(input(join(FX, 'raw/nikon-d3500.NEF')), join(out, 'prev.jpg'), 2560)
      expect(Math.max(prev.w, prev.h)).toBe(2560)
      const heicFull = await writeFull(input(join(FX, 'images/photo.heic')), join(out, 'heic.jpg'))
      expect([heicFull.w, heicFull.h]).toEqual([1600, 1200])
    },
    180_000
  )

  it('video: poster with preferred transform, codec, playability', async () => {
    const mp4 = await analysisWithInfo(input(join(FX, 'video/clip-h264.mp4')), 640)
    expect(mp4.info.decoder).toBe('video')
    expect(mp4.info.video).toMatchObject({ codec: 'avc1', playable: 'native', durationMs: 2000 })
    const portrait = await analysisWithInfo(input(join(FX, 'video/portrait-h264.mov')), 640)
    expect(portrait.a.h).toBeGreaterThan(portrait.a.w)
    expect([portrait.info.width, portrait.info.height]).toEqual([360, 640])
    const prores = await analysisWithInfo(input(join(FX, 'video/clip-prores.mov')), 640)
    expect(prores.info.video?.playable).toBe('proxy')
    expect(prores.info.video?.codec).toMatch(/^ap/)
  }, 120_000)

  it('transcodes an unplayable (ProRes) video into an H.264 MP4 that Chromium plays', async () => {
    const h = imageio()!
    const dest = join(out, 'proxy.mp4')
    const progress: number[] = []
    const r = await h.transcode({ path: join(FX, 'video/clip-prores.mov'), out: dest }, (p) => progress.push(p))
    expect(r.bytes).toBeGreaterThan(10_000)
    const v = await h.video({ path: dest })
    expect(v.codec).toBe('avc1')
    expect(v.playable).toBe('native')
    expect(Math.abs(v.durationMs - 1500)).toBeLessThan(100)
    expect(progress.every((p) => p >= 0 && p <= 1)).toBe(true)
  }, 120_000)

  it('reads Apple ContentIdentifiers from Live Photo stills and motion files', async () => {
    const ids = (await imageio()!.liveIds([join(FX, 'live/IMG_0001.HEIC'), join(FX, 'live/IMG_0001.MOV'), join(FX, 'live/pair.mov')])).ids
    expect(ids[0]).toBe('6D4C1A7B-2E1F-4B8E-9D35-6E4A0C2B9F11')
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).toBeNull()
  }, 60_000)

  it('survives a helper crash: pending calls fail, the next call respawns', async () => {
    const h = imageio()!
    const pending = h.info(join(FX, 'raw/fuji-xt20.RAF'))
    process.kill(h.pid!, 'SIGKILL')
    await expect(pending).rejects.toThrow()
    const again = await h.info(join(FX, 'images/photo.heic'))
    expect(again.uti).toBe('public.heic')
  }, 60_000)
})
