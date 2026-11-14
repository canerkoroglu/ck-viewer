import { describe, expect, it } from 'vitest'
import {
  assignSequence,
  formatDate,
  parseTemplate,
  planNames,
  renderStem,
  sidecarTarget,
  TemplateError,
  type NameContext,
  type PlanInput
} from '../src/core/fileops/template'

const taken = Date.UTC(2025, 4, 17, 9, 5, 7) // wall-clock "as if UTC"
const ctx = (over: Partial<NameContext> = {}): NameContext => ({
  stem: 'IMG_0042',
  ext: 'JPG',
  taken,
  camera: 'Canon EOS R5',
  make: 'Canon',
  rating: 4,
  city: 'Florence',
  seq: 7,
  ...over
})
const render = (t: string, over?: Partial<NameContext>) => renderStem(parseTemplate(t), ctx(over))

describe('rename template rendering', () => {
  it('renders every token', () => {
    expect(render('{date:YYYY-MM-DD}_{time:HHmmss}_{seq:4}')).toBe('2025-05-17_090507_0007')
    expect(render('{name}-{camera}-{rating}-{city}')).toBe('IMG_0042-Canon EOS R5-4-Florence')
    expect(render('{make}_{ext}_{seq}')).toBe('Canon_JPG_0007')
    expect(render('{date}')).toBe('2025-05-17')
    expect(render('{time}')).toBe('090507')
    expect(render('{date:YYMMDD}-{seq:2}')).toBe('250517-07')
    expect(formatDate(taken, 'YYYY/MM')).toBe('2025/05')
  })

  it('ignores a trailing .{ext} (the extension is always kept separately)', () => {
    expect(render('{name}.{ext}')).toBe('IMG_0042')
  })

  it('collapses separators left by empty tokens and falls back to the original stem', () => {
    expect(render('{date}_{city}_{seq:3}', { city: null })).toBe('2025-05-17_007')
    expect(render('{city}', { city: null })).toBe('IMG_0042')
    expect(render('{date}-{name}', { taken: null })).toBe('IMG_0042')
  })

  it('sanitizes path separators and reserved characters', () => {
    expect(render('{camera}', { camera: 'A/B:C*D?"E<F>G|H' })).toBe('A-B-C-D-E-F-G-H')
    expect(render('../{name}')).toBe('IMG_0042')
    expect(render('a\u0000b')).toBe('a-b')
  })

  it('limits the stem length', () => {
    expect(Buffer.byteLength(render('{name}', { stem: 'é'.repeat(300) }))).toBeLessThanOrEqual(200)
  })

  it('rejects unknown tokens and bad arguments', () => {
    expect(() => parseTemplate('{nope}')).toThrow(TemplateError)
    expect(() => parseTemplate('{seq:0}')).toThrow(TemplateError)
    expect(() => parseTemplate('{name')).toThrow(TemplateError)
  })

  it('keeps sidecar naming conventions', () => {
    expect(sidecarTarget('IMG_1.CR2', 'trip_001.CR2', 'IMG_1.xmp')).toBe('trip_001.xmp')
    expect(sidecarTarget('IMG_1.CR2', 'trip_001.CR2', 'IMG_1.CR2.xmp')).toBe('trip_001.CR2.xmp')
    expect(sidecarTarget('IMG_1.CR2', 'trip_001.CR2', 'IMG_1.XMP')).toBe('trip_001.XMP')
  })

  it('gives RAW+JPEG pairs one sequence number', () => {
    const seq = assignSequence(
      [
        { key: 1, group: 'f/img_1' },
        { key: 2, group: 'f/img_1' },
        { key: 3, group: 'f/img_2' }
      ],
      10
    )
    expect([seq.get(1), seq.get(2), seq.get(3)]).toEqual([10, 10, 11])
  })
})

const item = (key: number, from: string, desiredStem: string, extra: Partial<PlanInput> = {}): PlanInput => ({
  key,
  folder: 1,
  from,
  desiredStem,
  ext: from.slice(from.lastIndexOf('.') + 1),
  sidecars: [],
  ...extra
})

describe('collision resolution', () => {
  it('suffixes duplicate targets inside the batch', () => {
    const out = planNames([item(1, 'a.jpg', 'x'), item(2, 'b.jpg', 'x'), item(3, 'c.jpg', 'x')], () => ['a.jpg', 'b.jpg', 'c.jpg'], { onConflict: 'suffix' })
    expect(out.map((o) => [o.to, o.status])).toEqual([
      ['x.jpg', 'rename'],
      ['x-2.jpg', 'resolved'],
      ['x-3.jpg', 'resolved']
    ])
  })

  it('treats names case-insensitively and avoids existing files', () => {
    const out = planNames([item(1, 'a.jpg', 'X')], () => ['a.jpg', 'x.JPG', 'X-2.jpg'], { onConflict: 'suffix' })
    expect(out[0].to).toBe('X-3.jpg')
  })

  it('allows chains and swaps because sources are vacated', () => {
    const out = planNames([item(1, 'a.jpg', 'b'), item(2, 'b.jpg', 'a')], () => ['a.jpg', 'b.jpg'], { onConflict: 'suffix' })
    expect(out.map((o) => [o.from, o.to, o.status])).toEqual([
      ['a.jpg', 'b.jpg', 'rename'],
      ['b.jpg', 'a.jpg', 'rename']
    ])
  })

  it('keeps unchanged and blocked items in place and lets them occupy their names', () => {
    const out = planNames(
      [item(1, 'keep.jpg', 'keep'), item(2, 'b.jpg', 'keep'), item(3, 'ro.jpg', 'new', { blocked: 'read-only' }), item(4, 'd.jpg', 'ro')],
      () => ['keep.jpg', 'b.jpg', 'ro.jpg', 'd.jpg'],
      { onConflict: 'suffix' }
    )
    expect(out.map((o) => [o.to, o.status])).toEqual([
      ['keep.jpg', 'unchanged'],
      ['keep-2.jpg', 'resolved'],
      ['ro.jpg', 'blocked'],
      ['ro-2.jpg', 'resolved']
    ])
  })

  it('skip mode re-plans until stable: a skipped file keeps occupying its old name', () => {
    // 1 wants "taken" (exists, skipped) → stays "a.jpg"; 2 wanted "a" (vacated by 1 only if 1 moved) → skipped too.
    const out = planNames([item(1, 'a.jpg', 'taken'), item(2, 'b.jpg', 'a')], () => ['a.jpg', 'b.jpg', 'taken.jpg'], { onConflict: 'skip' })
    expect(out.map((o) => [o.to, o.status])).toEqual([
      ['a.jpg', 'skipped'],
      ['b.jpg', 'skipped']
    ])
  })

  it('renames sidecars with their primary and checks sidecar names for conflicts', () => {
    const out = planNames(
      [item(1, 'IMG_1.CR2', 'trip', { sidecars: [{ key: 11, from: 'IMG_1.xmp' }] })],
      () => ['IMG_1.CR2', 'IMG_1.xmp', 'trip.xmp'],
      { onConflict: 'suffix' }
    )
    expect(out[0].to).toBe('trip-2.CR2')
    expect(out[0].sidecars).toEqual([{ key: 11, from: 'IMG_1.xmp', to: 'trip-2.xmp' }])
  })

  it('scopes collisions to a folder', () => {
    const out = planNames([item(1, 'a.jpg', 'x'), item(2, 'b.jpg', 'x', { folder: 2 })], () => [], { onConflict: 'suffix' })
    expect(out.map((o) => o.to)).toEqual(['x.jpg', 'x.jpg'])
  })
})
