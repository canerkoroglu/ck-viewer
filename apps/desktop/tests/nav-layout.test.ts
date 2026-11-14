import { describe, expect, it } from 'vitest'
import { justify, masonry, pageNeighbor, rowOf, verticalNeighbor, visibleRange } from '../src/renderer/src/features/viewer/layout'

const W = 1000
const PAD = 10
const GAP = 6
const avail = W - PAD * 2

function rowsOf(l: ReturnType<typeof justify>) {
  const out: { start: number; end: number; h: number; width: number }[] = []
  for (let r = 0; r < l.rows; r++) {
    const s = l.rowStart[r]
    const e = l.rowStart[r + 1]
    out.push({ start: s, end: e, h: l.h[s], width: l.x[e - 1] + l.w[e - 1] - l.x[s] })
  }
  return out
}

describe('justified layout', () => {
  const aspects = [1.5, 0.67, 1.5, 1.33, 1, 1.78, 0.75, 1.5, 1.5, 2.4, 0.8, 1.5, 1.2]
  const l = justify((i) => aspects[i], aspects.length, W, 180, GAP, PAD)

  it('fills the available width exactly on every row but the last', () => {
    const rows = rowsOf(l)
    expect(rows.length).toBeGreaterThan(1)
    for (const r of rows.slice(0, -1)) expect(r.width).toBeCloseTo(avail, 1)
  })

  it('does not stretch the last row: target height, narrower than the container', () => {
    const last = rowsOf(l).at(-1)!
    expect(last.h).toBe(180)
    expect(last.width).toBeLessThanOrEqual(avail)
  })

  it('preserves each tile aspect ratio (within float drift on the closing tile)', () => {
    for (let i = 0; i < aspects.length; i++) expect(l.w[i] / l.h[i]).toBeCloseTo(aspects[i], 1)
  })

  it('keeps tiles of a row on one line with gaps and rows stacked downwards', () => {
    for (const r of rowsOf(l))
      for (let k = r.start + 1; k < r.end; k++) {
        expect(l.y[k]).toBe(l.y[r.start])
        expect(l.x[k]).toBeCloseTo(l.x[k - 1] + l.w[k - 1] + GAP, 3)
      }
    for (let i = 1; i < l.n; i++) expect(l.y[i]).toBeGreaterThanOrEqual(l.y[i - 1])
    expect(l.height).toBeCloseTo(l.y[l.n - 1] + l.h[l.n - 1] + PAD, 3)
  })

  it('row heights stay near the target', () => {
    for (const r of rowsOf(l)) expect(r.h).toBeGreaterThan(180 * 0.6)
  })

  it('scales a lone panorama down to the width', () => {
    const p = justify(() => 5, 1, W, 300, GAP, PAD)
    expect(p.w[0]).toBeCloseTo(avail, 3)
    expect(p.h[0]).toBeCloseTo(avail / 5, 3)
  })

  it('handles empty input', () => {
    const e = justify(() => 1, 0, W, 180, GAP, PAD)
    expect(e.rows).toBe(0)
    expect(e.height).toBe(PAD * 2)
  })

  it('↑/↓ move to the horizontally nearest tile in the adjacent row', () => {
    const many = justify((i) => [1.5, 0.67, 1, 1.78][i % 4], 60, W, 160, GAP, PAD)
    for (let i = 0; i < many.n; i++) {
      const r = rowOf(many, i)
      const down = verticalNeighbor(many, i, 1)
      if (r === many.rows - 1) expect(down).toBe(i)
      else {
        expect(rowOf(many, down)).toBe(r + 1)
        const cx = many.x[i] + many.w[i] / 2
        for (let k = many.rowStart[r + 1]; k < many.rowStart[r + 2]; k++)
          expect(Math.abs(many.x[down] + many.w[down] / 2 - cx)).toBeLessThanOrEqual(Math.abs(many.x[k] + many.w[k] / 2 - cx) + 1e-6)
      }
      const up = verticalNeighbor(many, i, -1)
      expect(rowOf(many, up)).toBe(Math.max(0, r - 1))
    }
  })

  it('PageDown moves at least a viewport down', () => {
    const many = justify(() => 1.5, 200, W, 160, GAP, PAD)
    const to = pageNeighbor(many, 0, 1, 500)
    expect(many.y[to] - many.y[0]).toBeGreaterThanOrEqual(500)
  })

  it('finds the visible range by binary search', () => {
    const many = justify(() => 1.5, 500, W, 160, GAP, PAD)
    const [a, b] = visibleRange(many, 2000, 2600)
    const hits: number[] = []
    for (let i = 0; i < many.n; i++) if (many.y[i] + many.h[i] > 2000 && many.y[i] < 2600) hits.push(i)
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((i) => i >= a && i < b)).toBe(true)
  })
})

describe('masonry layout', () => {
  const aspects = Array.from({ length: 40 }, (_, i) => [1.5, 0.67, 1, 0.8, 1.78][i % 5])
  const m = masonry((i) => aspects[i], aspects.length, W, 200, GAP, PAD)

  it('places every tile in a column of equal width with preserved aspect', () => {
    expect(m.cols).toBe(Math.floor((avail + GAP) / (200 + GAP)))
    for (let i = 0; i < m.n; i++) {
      expect(m.w[i]).toBeCloseTo((avail - GAP * (m.cols - 1)) / m.cols, 3)
      expect(m.w[i] / m.h[i]).toBeCloseTo(aspects[i], 3)
    }
  })

  it('tops never decrease (shortest column first), so visible ranges are contiguous', () => {
    for (let i = 1; i < m.n; i++) expect(m.y[i]).toBeGreaterThanOrEqual(m.y[i - 1])
  })

  it('↑/↓ stay in the same column', () => {
    for (let i = 0; i < m.n; i++) {
      const d = verticalNeighbor(m, i, 1)
      if (d !== i) {
        expect(m.col[d]).toBe(m.col[i])
        expect(m.y[d]).toBeGreaterThan(m.y[i])
      }
    }
  })
})
