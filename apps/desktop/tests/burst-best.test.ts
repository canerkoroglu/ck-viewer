import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  EYE_CLOSED_RATIO,
  EYE_OPEN_RATIO,
  WEIGHTS,
  chooseFamily,
  eyeOpenness,
  frameEyesOpen,
  frameInputs,
  mainFaces,
  pickBest,
  planPickBest,
  reasonsFor,
  relativeToMax,
  scoreBurst,
  weightedScore,
  type ShotInput,
  type VisionFace
} from '../src/core/stacks/best'
import { boxSharpness, centerBox, lumaOf, motionAnisotropy, peakSharpness } from '../src/media/shot-measures'
import { shotMeasure } from '../src/media/shot'
import { analysisImage } from '../src/media/decode'
import { closeImageio } from '../src/media/imageio'
import { cleanupTmp } from '../src/media/sources'

/** Burst best-shot scoring (pure): normalisation within the burst, signal drop-out, selection, Pick Best planning. */

const shot = (id: number, p: Partial<ShotInput> = {}): ShotInput => ({
  id,
  rating: 0,
  t: id * 100,
  blur: null,
  exposureUnder: null,
  exposureOver: null,
  faceFocus: null,
  faceQuality: null,
  signals: null,
  ...p
})
const face = (p: Partial<VisionFace> = {}): VisionFace => ({ x: 0.4, y: 0.3, w: 0.2, h: 0.25, quality: 0.6, leftEye: 0.3, rightEye: 0.3, sharpness: 200, ...p })
const signals = (center: number, peak = center, motion: number | null = 0.2, faces: VisionFace[] | null = null) => ({ center, peak, motion, faces })

describe('best-shot helpers', () => {
  it('maps eye-contour ratios to openness and keeps the worst face (each face: its more open eye)', () => {
    expect(eyeOpenness(EYE_CLOSED_RATIO)).toBe(0)
    expect(eyeOpenness(0.05)).toBe(0)
    expect(eyeOpenness(EYE_OPEN_RATIO)).toBe(1)
    expect(eyeOpenness(0.6)).toBe(1)
    expect(eyeOpenness(null)).toBeNull()
    expect(frameEyesOpen([face(), face({ leftEye: 0.1, rightEye: 0.11 })])).toBe(0)
    // A turned head squashes one eye: the more open eye speaks for the face.
    expect(frameEyesOpen([face({ leftEye: 0.1, rightEye: 0.3 })])).toBe(1)
    expect(frameEyesOpen([face({ leftEye: null, rightEye: null })])).toBeNull()
  })

  it('drops background faces', () => {
    const big = face({ h: 0.3 })
    const small = face({ h: 0.05 })
    expect(mainFaces([big, small])).toEqual([big])
    expect(mainFaces([])).toEqual([])
  })

  it('normalises relative to the burst maximum (√ for variances)', () => {
    expect(relativeToMax([50, 100, null])).toEqual([0.5, 1, null])
    expect(relativeToMax([25, 100], true)).toEqual([0.5, 1])
    expect(relativeToMax([0, null])).toEqual([null, null])
  })

  it('chooses the measure family covering the most frames', () => {
    const items = [
      { a: 1, b: 1 },
      { a: null, b: 2 },
      { a: null, b: 3 }
    ]
    expect(chooseFamily(items, [true, true, true], [(x) => x.a, (x) => x.b])).toBe(1)
    expect(chooseFamily(items, [true, false, false], [(x) => x.a, (x) => x.b])).toBe(0)
  })

  it('takes the weighted mean of present components only', () => {
    expect(weightedScore({})).toBe(0)
    expect(weightedScore({ sharpness: 0.5 })).toBe(0.5)
    const both = weightedScore({ sharpness: 1, exposure: 0 })
    expect(both).toBeCloseTo(WEIGHTS.sharpness / (WEIGHTS.sharpness + WEIGHTS.exposure))
  })

  it('breaks score ties by rating, then capture time, then id', () => {
    expect(
      pickBest([
        { id: 1, score: 0.5, rating: 0, t: 1 },
        { id: 2, score: 0.5, rating: 3, t: 2 }
      ])
    ).toBe(2)
    expect(
      pickBest([
        { id: 5, score: 0.5, rating: 0, t: 2 },
        { id: 4, score: 0.5, rating: 0, t: 1 }
      ])
    ).toBe(4)
    expect(
      pickBest([
        { id: 5, score: 0.5, rating: 0, t: null },
        { id: 4, score: 0.5, rating: 0, t: null }
      ])
    ).toBe(4)
    expect(
      pickBest([
        { id: 1, score: 0.4, rating: 5, t: 1 },
        { id: 2, score: 0.6, rating: 0, t: 2 }
      ])
    ).toBe(2)
  })

  it('names the components the best frame leads on, or "overall"', () => {
    expect(
      reasonsFor({ sharpness: 1, exposure: 0.9 }, [
        { sharpness: 1, exposure: 0.9 },
        { sharpness: 0.6, exposure: 0.9 }
      ])
    ).toEqual(['sharpest'])
    expect(reasonsFor({ sharpness: 0.9 }, [{ sharpness: 0.9 }, { sharpness: 1 }])).toEqual(['overall'])
    // Eyes count only when actually open.
    expect(reasonsFor({ eyesOpen: 0.3 }, [{ eyesOpen: 0.3 }, { eyesOpen: 0 }])).toEqual(['overall'])
  })
})

describe('scoreBurst', () => {
  it('picks the sharpest centre in a burst without people, from shot signals over the blur score', () => {
    const r = scoreBurst([
      shot(1, { blur: 900, signals: signals(100) }),
      shot(2, { blur: 100, signals: signals(400) }),
      shot(3, { blur: 200, signals: signals(50) })
    ])
    expect(r.bestId).toBe(2)
    expect(r.scores[1].components.sharpness).toBe(1)
    expect(r.scores[0].components.sharpness).toBeCloseTo(0.5, 3)
    expect(r.reasons).toContain('sharpest')
  })

  it('falls back to the whole-image blur score until signals cover the burst', () => {
    const r = scoreBurst([shot(1, { blur: 120 }), shot(2, { blur: 480 }), shot(3, { blur: 90, signals: signals(1000) })])
    expect(r.bestId).toBe(2)
  })

  it('prefers open eyes over a slightly sharper blink in a people burst', () => {
    const r = scoreBurst([
      shot(1, { signals: signals(300, 300, 0.2, [face({ sharpness: 400, leftEye: 0.08, rightEye: 0.09 })]) }),
      shot(2, { signals: signals(280, 280, 0.2, [face({ sharpness: 360 })]) })
    ])
    expect(r.bestId).toBe(2)
    expect(r.scores[0].components.eyesOpen).toBe(0)
    expect(r.scores[1].components.eyesOpen).toBe(1)
    expect(r.reasons).toContain('eyesOpen')
  })

  it('scores a people-burst frame without a face 0 on the subject, whatever its background sharpness', () => {
    const r = scoreBurst([
      shot(1, { signals: signals(900, 900, 0.2, []) }),
      shot(2, { signals: signals(100, 100, 0.2, [face({ sharpness: 150 })]) }),
      shot(3, { signals: signals(100, 100, 0.2, [face({ sharpness: 200 })]) })
    ])
    expect(r.scores[0].components.sharpness).toBe(0)
    expect(r.scores[0].components.faceQuality).toBe(0)
    expect(r.bestId).toBe(3)
  })

  it('uses face-pipeline focus and detector quality when Vision is unavailable', () => {
    const r = scoreBurst([shot(1, { blur: 900, faceFocus: 0.3, faceQuality: 0.4 }), shot(2, { blur: 100, faceFocus: 0.9, faceQuality: 0.5 })])
    expect(r.bestId).toBe(2)
    expect(r.scores[1].components).toMatchObject({ sharpness: 1, faceQuality: 1 })
    expect(r.scores[0].components.eyesOpen).toBeUndefined()
  })

  it('penalises clipped exposure and motion blur, and drops missing signals', () => {
    const r = scoreBurst([
      shot(1, { exposureOver: 0.8, exposureUnder: 0, signals: signals(100, 100, 0.1) }),
      shot(2, { exposureOver: 0, exposureUnder: 0.05, signals: signals(100, 100, 0.1) }),
      shot(3, { exposureOver: 0, exposureUnder: 0, signals: signals(100, 100, 0.6) })
    ])
    expect(r.scores[0].components.exposure).toBeCloseTo(0.2)
    expect(r.scores[2].components.steadiness).toBe(0)
    expect(r.scores[1].components.steadiness).toBe(1)
    expect(r.bestId).toBe(2)
    // Nothing measured at all: every component drops out, ties go to the earlier frame.
    const none = scoreBurst([shot(7), shot(6, { t: 1 })])
    expect(none.scores.every((s) => s.score === 0 && Object.keys(s.components).length === 0)).toBe(true)
    expect(none.bestId).toBe(6)
    expect(none.reasons).toEqual(['overall'])
  })

  it('merges a RAW+JPEG frame: the still first, gaps from the RAW', () => {
    const inputs = new Map([
      [10, shot(10, { blur: null, rating: 0 })],
      [11, shot(11, { blur: 300, rating: 2 })]
    ])
    const [f] = frameInputs([{ id: 10, photos: [10, 11] }], inputs)
    expect(f).toMatchObject({ id: 10, blur: 300, rating: 2 })
    expect(frameInputs([{ id: 99, photos: [99] }], inputs)[0]).toMatchObject({ id: 99, blur: null })
  })
})

describe('planPickBest', () => {
  const stacks = [
    {
      id: 1,
      coverId: 10,
      coverManual: false,
      bestId: 11,
      members: [
        { id: 10, flag: null, best: false },
        { id: 11, flag: null, best: true },
        { id: 12, flag: 'pick' as const, best: false },
        { id: 13, flag: 'reject' as const, best: false }
      ]
    },
    {
      id: 2,
      coverId: 20,
      coverManual: true,
      bestId: 21,
      members: [
        { id: 20, flag: null, best: false },
        { id: 21, flag: null, best: true }
      ]
    },
    { id: 3, coverId: 30, coverManual: false, bestId: null, members: [{ id: 30, flag: null, best: false }] },
    {
      id: 4,
      coverId: 40,
      coverManual: false,
      bestId: 40,
      members: [
        { id: 40, flag: null, best: true },
        { id: 41, flag: null, best: false }
      ]
    }
  ]
  it('sets covers, skips hand-set covers and unscored bursts, rejects only unflagged other frames', () => {
    const p = planPickBest(stacks, true)
    expect(p.covers).toEqual([{ stackId: 1, photoId: 11 }])
    expect(p.rejects).toEqual([10, 41])
    expect(p).toMatchObject({ bursts: 3, skippedManual: 1, unscored: 1 })
    expect(planPickBest(stacks, false).rejects).toEqual([])
  })
})

describe('shot measures', () => {
  const W = 64
  const H = 48
  const checker = (cell: number) => {
    const g = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? 230 : 20
    return g
  }
  /** Horizontal box blur of `r` px (motion along x). */
  const smearX = (g: Uint8Array, r: number) => {
    const out = new Uint8Array(g.length)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let s = 0
        let n = 0
        for (let d = -r; d <= r; d++) {
          const xx = Math.min(W - 1, Math.max(0, x + d))
          s += g[y * W + xx]
          n++
        }
        out[y * W + x] = Math.round(s / n)
      }
    return out
  }

  it('converts RGB to luma', () => {
    expect([...lumaOf(new Uint8Array([255, 255, 255, 0, 0, 0, 255, 0, 0]), 3, 1)]).toEqual([255, 0, 54])
  })

  it('finds a sharp frame sharper than a smeared one, everywhere and at its peak', () => {
    const sharp = checker(4)
    const soft = smearX(sharp, 3)
    const c = centerBox(W, H)
    expect(boxSharpness(sharp, W, H, c)).toBeGreaterThan(boxSharpness(soft, W, H, c) * 2)
    expect(peakSharpness(sharp, W, H)).toBeGreaterThan(peakSharpness(soft, W, H))
    expect(boxSharpness(sharp, W, H, { x: 0, y: 0, w: 2, h: 2 })).toBe(0)
  })

  it('sees directional (motion) blur as anisotropy', () => {
    // Smooth texture with edges in many directions (a checkerboard is itself axis-aligned).
    const waves = new Uint8Array(W * H)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        waves[y * W + x] = Math.round(128 + 40 * Math.sin(0.9 * x + 0.4 * y) + 40 * Math.sin(-0.5 * x + 0.8 * y) + 30 * Math.sin(0.7 * x - 0.7 * y))
    const c = centerBox(W, H, 0.8)
    const steady = motionAnisotropy(waves, W, H, c)
    const shaken = motionAnisotropy(smearX(waves, 2), W, H, c)
    expect(shaken, `steady ${steady}, shaken ${shaken}`).toBeGreaterThan(steady + 0.15)
    expect(motionAnisotropy(new Uint8Array(W * H), W, H, c)).toBe(0)
  })
})

const BIN = join(__dirname, '..', 'resources/bin/ck-imageio')
const CREW = join(__dirname, '..', '.cache/fixtures/library/trip-italy/sts061-05-031.jpg')
const helperReady = process.platform === 'darwin' && existsSync(BIN) && existsSync(CREW)

describe.skipIf(!helperReady)('shot measure via ck-imageio (Vision)', () => {
  beforeAll(() => {
    process.env.CK_IMAGEIO = BIN
  })
  afterAll(() => {
    closeImageio()
    cleanupTmp()
  })
  it('finds the crew faces with capture quality and open-eye ratios on the analysis image', async () => {
    const a = await analysisImage({ path: CREW, ext: 'jpg', mt: 'image' }, 1280)
    const m = await shotMeasure(a)
    expect(m.center).toBeGreaterThan(0)
    expect(m.motion).toBeGreaterThanOrEqual(0)
    expect(m.motion).toBeLessThanOrEqual(1)
    expect(m.faces?.length ?? 0).toBeGreaterThanOrEqual(5)
    for (const f of m.faces!) {
      expect(f.x).toBeGreaterThanOrEqual(0)
      expect(f.y + f.h).toBeLessThanOrEqual(1.01)
      expect(f.quality).toBeGreaterThan(0)
      expect(f.quality).toBeLessThanOrEqual(1)
      expect(f.sharpness).toBeGreaterThan(0)
    }
    // Astronauts looking at the camera: the main faces' eyes read as open.
    expect(frameEyesOpen(mainFaces(m.faces!))).toBeGreaterThan(0.5)
  })
})
