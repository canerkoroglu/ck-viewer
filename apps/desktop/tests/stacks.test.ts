import { describe, expect, it } from 'vitest'
import { pairRawJpeg, type PairFile } from '../src/core/stacks/pairing'
import { burstTagsOf, cameraKey, segmentBursts, sharpestCover, type BurstFrame } from '../src/core/stacks/bursts'
import { collapseStacks, type StackMember } from '../src/core/stacks/collapse'

/** Pure stacking rules: RAW+JPEG pairing, burst segmentation, sharpest cover, query collapse. */

let nextId = 1
const file = (folderId: number, name: string): PairFile => ({ photoId: nextId++, folderId, name, ext: name.split('.').pop()!.toLowerCase() })

describe('RAW+JPEG pairing', () => {
  it('pairs one RAW with one JPEG/HEIC of the same stem in the same folder (case-insensitive)', () => {
    const raw = file(1, 'IMG_0001.CR3')
    const jpg = file(1, 'img_0001.JPG')
    const heicRaw = file(1, 'DSC_7.NEF')
    const heic = file(1, 'DSC_7.heic')
    const pairs = pairRawJpeg([raw, jpg, heicRaw, heic])
    expect(pairs).toEqual(
      [
        { raw: raw.photoId, still: jpg.photoId },
        { raw: heicRaw.photoId, still: heic.photoId }
      ].sort((a, b) => a.still - b.still)
    )
  })

  it('ignores XMP sidecars and other files sharing the stem', () => {
    const raw = file(2, 'A.arw')
    const jpg = file(2, 'A.jpg')
    const xmp = file(2, 'A.xmp')
    const mov = file(2, 'A.mov')
    expect(pairRawJpeg([raw, jpg, xmp, mov])).toEqual([{ raw: raw.photoId, still: jpg.photoId }])
  })

  it('does not pair across folders, different stems, two RAWs or two stills with one stem', () => {
    expect(pairRawJpeg([file(3, 'B.cr2'), file(4, 'B.jpg')])).toEqual([])
    expect(pairRawJpeg([file(3, 'C.cr2'), file(3, 'C-edit.jpg')])).toEqual([])
    expect(pairRawJpeg([file(3, 'D.cr2'), file(3, 'D.dng'), file(3, 'D.jpg')])).toEqual([])
    expect(pairRawJpeg([file(3, 'E.cr2'), file(3, 'E.jpg'), file(3, 'E.heic')])).toEqual([])
    expect(pairRawJpeg([file(3, 'F.jpg'), file(3, 'F.png')])).toEqual([])
  })

  it('treats "IMG.0001.CR2" stems by the last dot only', () => {
    const raw = file(5, 'IMG.0001.CR2')
    const jpg = file(5, 'IMG.0001.jpg')
    expect(pairRawJpeg([raw, jpg, file(5, 'IMG.0002.jpg')])).toEqual([{ raw: raw.photoId, still: jpg.photoId }])
  })
})

const H = 0x5a5a3c3c
const frame = (id: number, t: number | null, extra: Partial<BurstFrame> = {}): BurstFrame => ({
  id,
  camera: 'canon|eos r5|123',
  t,
  hi: H,
  lo: H,
  burstKey: null,
  seq: null,
  ...extra
})
const opts = { gapMs: 2000, maxHamming: 12 }

describe('burst segmentation', () => {
  it('chains consecutive similar frames ≤ gap apart and splits on gaps', () => {
    const frames = [frame(1, 0), frame(2, 400), frame(3, 900), frame(4, 2600), frame(5, 9000), frame(6, 9500)]
    expect(segmentBursts(frames, opts)).toEqual([
      [1, 2, 3, 4],
      [5, 6]
    ])
  })

  it('requires the same camera and visual similarity', () => {
    const frames = [frame(1, 0), frame(2, 300, { camera: 'sony|a7|9' }), frame(3, 600, { lo: ~H >>> 0 }), frame(4, 900)]
    // 3 looks different from 1 (and 2 is another camera), so 1 and 4 are not consecutive-similar either.
    expect(segmentBursts(frames, opts)).toEqual([])
    expect(segmentBursts([frame(1, 0), frame(2, 500, { lo: (H ^ 0b111) >>> 0 })], opts)).toEqual([[1, 2]])
  })

  it('uses embedding similarity and drive-mode sequence numbers when hashes differ', () => {
    const a = frame(1, 0, { hi: null, lo: null })
    const b = frame(2, 800, { hi: null, lo: null })
    expect(segmentBursts([a, b], opts)).toEqual([])
    expect(segmentBursts([a, b], { ...opts, similar: (x, y) => x + y === 3 })).toEqual([[1, 2]])
    expect(
      segmentBursts(
        [
          { ...a, seq: 4 },
          { ...b, seq: 5 }
        ],
        opts
      )
    ).toEqual([[1, 2]])
    expect(
      segmentBursts(
        [
          { ...a, seq: 4 },
          { ...b, seq: 7 }
        ],
        opts
      )
    ).toEqual([])
  })

  it('groups Apple BurstUUID frames regardless of gaps, and never chains unknown cameras', () => {
    const frames = [
      frame(1, 0, { burstKey: 'apple:X' }),
      frame(2, 5000, { burstKey: 'apple:X' }),
      frame(3, 5100, { camera: null }),
      frame(4, 5200, { camera: null })
    ]
    expect(segmentBursts(frames, opts)).toEqual([[1, 2]])
  })

  it('reads burst tags from ExifTool output', () => {
    expect(burstTagsOf({ BurstUUID: '5d3c2f1e-0b1a-4c2d-9e8f-7a6b5c4d3e2f', SequenceNumber: 3 })).toEqual({
      key: 'apple:5D3C2F1E-0B1A-4C2D-9E8F-7A6B5C4D3E2F',
      seq: 3
    })
    expect(burstTagsOf({ SequenceNumber: 'Single' })).toEqual({ key: null, seq: null })
    expect(burstTagsOf({ SequenceNumber: '0' })).toEqual({ key: null, seq: null })
    expect(cameraKey(null, null, 'x')).toBeNull()
    expect(cameraKey('Canon', 'EOS R5', null)).toBe('canon|eos r5|')
  })
})

describe('sharpest cover', () => {
  it('prefers face focus when faces exist, else blur score; ties → rating, then earlier', () => {
    expect(
      sharpestCover([
        { id: 1, faceFocus: 0.4, blur: 900, rating: 0, t: 0 },
        { id: 2, faceFocus: 0.8, blur: 100, rating: 0, t: 1 },
        { id: 3, faceFocus: null, blur: 2000, rating: 5, t: 2 }
      ])
    ).toBe(2)
    expect(
      sharpestCover([
        { id: 1, faceFocus: null, blur: 50, rating: 0, t: 0 },
        { id: 2, faceFocus: null, blur: 300, rating: 0, t: 1 },
        { id: 3, faceFocus: null, blur: null, rating: 5, t: 2 }
      ])
    ).toBe(2)
    expect(
      sharpestCover([
        { id: 5, faceFocus: null, blur: 300, rating: 2, t: 9 },
        { id: 6, faceFocus: null, blur: 300, rating: 4, t: 10 },
        { id: 7, faceFocus: null, blur: 300, rating: 4, t: 3 }
      ])
    ).toBe(7)
  })
})

describe('query collapse', () => {
  const members = new Map<number, StackMember>([
    [2, { stackId: 10, cover: 3 }],
    [3, { stackId: 10, cover: 3 }],
    [4, { stackId: 10, cover: 3 }],
    [6, { stackId: 20, cover: 99 }],
    [7, { stackId: 20, cover: 99 }],
    [8, { stackId: 30, cover: 8 }]
  ])
  const ids = [1, 2, 3, 4, 5, 6, 7, 8]
  const pick = (order: number[]) => order.map((i) => ids[i])

  it('keeps one head per stack at the head position (cover, else first matching member)', () => {
    const r = collapseStacks(ids, (id) => members.get(id), { collapse: true, expanded: new Set() })
    expect(pick(r.order)).toEqual([1, 3, 5, 6, 8])
    expect([...r.heads]).toEqual([
      [3, { stackId: 10, count: 3 }],
      [6, { stackId: 20, count: 2 }]
    ])
    expect(r.open.size).toBe(0)
  })

  it('shows expanded members right after their head', () => {
    const r = collapseStacks(ids, (id) => members.get(id), { collapse: true, expanded: new Set([10]) })
    expect(pick(r.order)).toEqual([1, 3, 2, 4, 5, 6, 8])
    expect([...r.open].sort()).toEqual([2, 3, 4])
  })

  it('keeps every id when not collapsing but still reports heads', () => {
    const r = collapseStacks(ids, (id) => members.get(id), { collapse: false, expanded: new Set() })
    expect(pick(r.order)).toEqual(ids)
    expect([...r.heads.keys()]).toEqual([3, 6])
  })
})
