import { describe, expect, it } from 'vitest'
import { BLOCK, F32Rows, I8Rows, withRowsSync } from '../src/ai/simd'

/** The SIMD kernels against the plain loops they replace. */

let seed = 1
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1
const f32 = (n: number) => Float32Array.from({ length: n }, rnd)
const i8 = (n: number) => Int8Array.from({ length: n }, () => Math.round(rnd() * 127))
const plain = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((s, x, i) => s + x * b[i], 0)

describe('SIMD dot products', () => {
  // 20 and 1 are not multiples of the kernels' step: the rows are padded.
  it.each([1, 16, 20, 128, 512, 768])('float32 rows, %i values', (dim) => {
    const vecs = Array.from({ length: 9 }, () => f32(dim))
    const m = new F32Rows(dim)
    m.reserve(vecs.length)
    vecs.forEach((v, i) => m.set(i, v))
    const got = m.dots(2, 1, 8)
    expect(got).toHaveLength(8)
    got.forEach((g, i) => expect(g).toBeCloseTo(plain(vecs[2], vecs[i + 1]), 4))
  })

  it.each([20, 768])('int8 rows against a float32 vector, %i values', (dim) => {
    const rows = Array.from({ length: 5 }, () => i8(dim))
    const m = new I8Rows(dim)
    m.reserve(rows.length)
    rows.forEach((r, i) => m.row(i).set(r))
    const q = f32(dim)
    m.dots(q, 0, 5).forEach((g, i) => expect(g / 127).toBeCloseTo(plain(rows[i], q) / 127, 4))
  })

  it('int8 rows with each other, exactly (also at the ends of the range)', () => {
    const rows = [new Int8Array(768).fill(-127), new Int8Array(768).fill(127), i8(768), i8(768)]
    const m = new I8Rows(768)
    m.reserve(rows.length)
    rows.forEach((r, i) => m.row(i).set(r))
    expect([...m.dotsOf(0, [0, 1, 2, 3], 4)]).toEqual(rows.map((r) => plain(rows[0], r)))
    expect([...m.dotsOf(3, [2, 1], 2)]).toEqual([plain(rows[3], rows[2]), plain(rows[3], rows[1])])
  })

  it('keeps the rows when the memory grows', () => {
    const m = new I8Rows(768)
    m.reserve(1)
    const first = i8(768)
    m.row(0).set(first)
    m.reserve(BLOCK * 4)
    expect(m.row(0)).toEqual(first)
    expect(m.dotsOf(BLOCK * 4 - 1, [0], 1)[0]).toBe(0)
  })

  it('gives nested callers separate rows, and clears what the last one left', () => {
    const [a, b] = [f32(32), f32(20)]
    withRowsSync([a], 0, (outer) => {
      withRowsSync([b, b], 0, (inner) => expect(inner.dots(0, 1, 1)[0]).toBeCloseTo(plain(b, b), 4))
      expect(outer.dots(0, 0, 1)[0]).toBeCloseTo(plain(a, a), 4)
    })
    withRowsSync([b], 0, (m) => expect(m.dots(0, 0, 1)[0]).toBeCloseTo(plain(b, b), 4))
    expect(withRowsSync([], 0, (m) => m.dots(0, 0, 0).length)).toBe(0)
  })
})
