import { describe, expect, it } from 'vitest'
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import * as ort from 'onnxruntime-node'
import { detectFaces, type Detection, type RgbImage, type YunetOutputs } from '../src/ai/faces/yunet'
import { alignFace, umeyama, ARCFACE_TEMPLATE } from '../src/ai/faces/align'
import { EMBEDDERS, cosine, faceQuality, l2normalize, toTensor } from '../src/ai/faces/embed'

const ROOT = resolve(__dirname, '..')
const LIB = join(ROOT, '.cache/fixtures/library')
const MODELS = join(ROOT, 'resources/models')

function find(name: string, dir = LIB): string {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) {
      const r = find(name, p)
      if (r) return r
    } else if (e === name) return p
  }
  return ''
}

async function load(name: string): Promise<RgbImage> {
  const { data, info } = await sharp(find(name)).rotate().resize(1280, 1280, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
}

ort.env.logLevel = 'error'
const opts: ort.InferenceSession.SessionOptions = { logSeverityLevel: 3 }
const yunet = ort.InferenceSession.create(join(MODELS, 'face_detection_yunet_2026may.onnx'), opts)
const sface = ort.InferenceSession.create(join(MODELS, 'face_recognition_sface_2021dec.onnx'), opts)

async function detect(img: RgbImage): Promise<Detection[]> {
  const s = await yunet
  return detectFaces(
    img,
    async (input, width, height) => {
      const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, height, width]) })
      const out: YunetOutputs = {}
      for (const k of s.outputNames) out[k] = r[k].data as Float32Array
      return out
    },
    { scoreThreshold: 0.6 }
  )
}

async function embed(img: RgbImage, d: Detection): Promise<Float32Array> {
  const s = await sface
  const crop = alignFace(img, d.kps)
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', toTensor(EMBEDDERS['sface-2021dec'], [crop]), [1, 3, 112, 112]) })
  return l2normalize(new Float32Array(r[s.outputNames[0]].data as Float32Array))
}

describe('YuNet detection', () => {
  it('finds the STS-61 crew in sts061-05-031.jpg', async () => {
    const img = await load('sts061-05-031.jpg')
    const dets = await detect(img)
    expect(dets.length).toBeGreaterThanOrEqual(6)
    expect(dets.length).toBeLessThanOrEqual(8)
    for (const d of dets) {
      expect(d.score).toBeGreaterThanOrEqual(0.6)
      // Landmarks inside (or very near) the box; eyes above the mouth.
      expect(d.kps[1]).toBeLessThan(d.kps[7])
      expect(d.kps[0]).toBeLessThan(d.kps[2])
      expect(d.kps[4]).toBeGreaterThan(d.x - d.w * 0.2)
      expect(d.kps[4]).toBeLessThan(d.x + d.w * 1.2)
      const q = faceQuality(img, d, d.kps, d.score)
      expect(q.quality).toBeGreaterThan(0)
      expect(q.sharpness).toBeGreaterThan(0)
    }
  }, 30000)

  it('finds nothing in a gradient', async () => {
    expect(await detect(await load('gradient-01.jpg'))).toHaveLength(0)
  }, 30000)
})

describe('Umeyama alignment', () => {
  it('recovers a known similarity transform', () => {
    const angle = 0.3
    const k = 1.7
    const truth = { a: k * Math.cos(angle), b: k * Math.sin(angle), tx: 12.5, ty: -4 }
    const src = [10, 20, 40, 22, 25, 35, 12, 50, 38, 51]
    const dst: number[] = []
    for (let i = 0; i < 5; i++) {
      const [x, y] = [src[2 * i], src[2 * i + 1]]
      dst.push(truth.a * x - truth.b * y + truth.tx, truth.b * x + truth.a * y + truth.ty)
    }
    const m = umeyama(src, dst)
    expect(m.a).toBeCloseTo(truth.a, 6)
    expect(m.b).toBeCloseTo(truth.b, 6)
    expect(m.tx).toBeCloseTo(truth.tx, 6)
    expect(m.ty).toBeCloseTo(truth.ty, 6)
  })

  it('maps template onto itself as identity and least-squares fits noisy points', () => {
    const id = umeyama(ARCFACE_TEMPLATE, ARCFACE_TEMPLATE)
    expect(id.a).toBeCloseTo(1, 9)
    expect(id.b).toBeCloseTo(0, 9)
    const noisy = ARCFACE_TEMPLATE.map((v, i) => v * 2 + (i % 3 === 0 ? 0.5 : -0.3) + 100)
    const m = umeyama(noisy, ARCFACE_TEMPLATE)
    expect(Math.hypot(m.a, m.b)).toBeCloseTo(0.5, 2)
    expect(Math.abs(m.b)).toBeLessThan(0.01)
  })

  it('warps a synthetic image so landmarks land on the template', () => {
    const W = 300
    const H = 300
    const data = new Uint8Array(W * H * 3)
    // Bright dot at the source left-eye position.
    const src = ARCFACE_TEMPLATE.map((v) => v * 2 + 40)
    const [ex, ey] = [Math.round(src[0]), Math.round(src[1])]
    for (let y = ey - 2; y <= ey + 2; y++) for (let x = ex - 2; x <= ex + 2; x++) data[(y * W + x) * 3] = 255
    const crop = alignFace({ w: W, h: H, data }, src)
    const tx = Math.round(ARCFACE_TEMPLATE[0])
    const ty = Math.round(ARCFACE_TEMPLATE[1])
    expect(crop[(ty * 112 + tx) * 3]).toBeGreaterThan(200)
  })
})

describe('SFace embeddings', () => {
  it('same astronaut across mission photos scores higher than different people', async () => {
    const pairs: [string, string][] = [
      ['sts061-05-031.jpg', 'sts061-11-004.jpg'],
      ['sts062-16-004.jpg', 'sts062-17-025.jpg'],
      ['sts064-30-006.jpg', 'sts064-24-029.jpg']
    ]
    let checked = 0
    for (const [a, b] of pairs) {
      const ia = await load(a)
      const ib = await load(b)
      const ea = await Promise.all((await detect(ia)).map((d) => embed(ia, d)))
      const eb = await Promise.all((await detect(ib)).map((d) => embed(ib, d)))
      if (!ea.length || !eb.length) continue
      // For each face in A: best match in B (same crew, mostly the same people) vs. best match among other faces in A
      // (different people in one photo).
      const cross: number[] = []
      const within: number[] = []
      for (let i = 0; i < ea.length; i++) {
        cross.push(Math.max(...eb.map((v) => cosine(ea[i], v))))
        for (let j = i + 1; j < ea.length; j++) within.push(cosine(ea[i], ea[j]))
      }
      cross.sort((x, y) => y - x)
      const topCross = cross.slice(0, Math.max(1, Math.floor(cross.length / 2)))
      const meanTop = topCross.reduce((s, v) => s + v, 0) / topCross.length
      const meanWithin = within.length ? within.reduce((s, v) => s + v, 0) / within.length : 0
      expect(meanTop).toBeGreaterThan(0.363)
      expect(meanTop).toBeGreaterThan(meanWithin + 0.15)
      checked++
    }
    expect(checked).toBeGreaterThanOrEqual(2)
  }, 60000)
})
