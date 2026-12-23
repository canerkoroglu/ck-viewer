import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExifTool } from 'exiftool-vendored'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vitest'
import { BURST_MAX_HAMMING, cameraKey, segmentBursts, type BurstFrame } from '../src/core/stacks/bursts'
import { pairRawJpeg } from '../src/core/stacks/pairing'
import { dHashOf } from '../src/media/decode'
import { APP_DIR, makeLibrary, manifest } from './e2e/harness'

/** 64-bit hash → [hi, lo] uint32 halves (the detector reads them from SQL). */
function splitHash(v: bigint): [number, number] {
  const u = BigInt.asUintN(64, v)
  return [Number(u >> 32n), Number(u & 0xffffffffn)]
}

/**
 * The e2e library builder (no Electron): the copy is identical to the fixtures and its generated `stacks/` folder
 * really is one RAW+JPEG pair and one 4-frame burst by the same rules Core applies.
 */

const ready = existsSync(join(APP_DIR, '.cache/fixtures/library')) && existsSync(join(APP_DIR, '.cache/fixtures/media/raw/fuji-xt20.RAF'))
const work = mkdtempSync(join(tmpdir(), 'ck-e2e-lib-'))
const et = new ExifTool({ maxProcs: 1 })
afterAll(async () => {
  await et.end()
  rmSync(work, { recursive: true, force: true })
})

describe.skipIf(!ready)('e2e library fixture', () => {
  it('copies the fixture library byte- and mtime-identically and adds the stacks folder', async () => {
    const lib = await makeLibrary(work)
    const source = manifest(join(APP_DIR, '.cache/fixtures/library'))
    const copy = manifest(lib)
    for (const [rel, fp] of source) {
      const c = copy.get(rel)
      expect({ sha256: c?.sha256, size: c?.size }, rel).toEqual({ sha256: fp.sha256, size: fp.size })
      // cpSync's preserveTimestamps goes through utimes (µs precision): identical to the millisecond.
      expect(c!.mtimeNs / 1_000_000n, rel).toBe(fp.mtimeNs / 1_000_000n)
    }
    expect([...copy.keys()].filter((rel) => !source.has(rel)).sort()).toEqual([
      'stacks/DSCF0001.JPG',
      'stacks/DSCF0001.RAF',
      'stacks/burst-1.jpg',
      'stacks/burst-2.jpg',
      'stacks/burst-3.jpg',
      'stacks/burst-4.jpg'
    ])
  })

  it('stacks/ holds exactly one RAW+JPEG pair and one burst of four', async () => {
    const dir = join(work, 'library/stacks')
    const names = readdirSync(dir).sort()
    const ids = new Map(names.map((n, i) => [n, i + 1]))
    const pairs = pairRawJpeg(names.map((name) => ({ photoId: ids.get(name)!, folderId: 1, name, ext: name.split('.').pop()!.toLowerCase() })))
    expect(pairs).toEqual([{ raw: ids.get('DSCF0001.RAF'), still: ids.get('DSCF0001.JPG') }])

    const frames: BurstFrame[] = []
    for (const name of names.filter((n) => n !== 'DSCF0001.RAF')) {
      const tags = await et.read(join(dir, name))
      const taken = tags.DateTimeOriginal
      const { data, info } = await sharp(join(dir, name)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const [hi, lo] = splitHash(BigInt(await dHashOf({ w: info.width, h: info.height, data })))
      frames.push({
        id: ids.get(name)!,
        camera: cameraKey(tags.Make ?? null, tags.Model ?? null, null),
        t: typeof taken === 'object' && taken && 'toMillis' in taken ? taken.toMillis() : null,
        hi,
        lo,
        burstKey: null,
        seq: null
      })
    }
    frames.sort((a, b) => (a.t ?? 0) - (b.t ?? 0))
    const bursts = segmentBursts(frames, { gapMs: 2000, maxHamming: BURST_MAX_HAMMING })
    expect(bursts).toEqual([['burst-1.jpg', 'burst-2.jpg', 'burst-3.jpg', 'burst-4.jpg'].map((n) => ids.get(n))])
  }, 60_000)
})
