import { describe, expect, it } from 'vitest'
import type { RuleNode } from '@shared/query'
import { justify } from '../src/renderer/src/features/viewer/layout'
import { marqueeSelection, positionedHits, rectOf, rowHits, uniformHits } from '../src/renderer/src/features/viewer/marquee'
import { areaOf, withArea, withoutArea } from '../src/renderer/src/features/map/mapModel'

/** Marquee selection geometry (BRW-08) and the map's live area filter (GEO-02), pure. */

describe('marquee geometry', () => {
  // 4 columns of 100 px cells, 10 px gaps, 10 px padding: cell c/row r spans [10 + 110c, 110 + 110c).
  const g = { cols: 4, cell: 100, gap: 10, pad: 10, total: 10 }

  it('maps a rectangle to the uniform-grid cells it touches', () => {
    expect(uniformHits(rectOf({ x: 50, y: 50 }, { x: 130, y: 60 }), g)).toEqual([0, 1])
    // Corners given in any order; spans rows 0–1, columns 1–2.
    expect(uniformHits(rectOf({ x: 250, y: 150 }, { x: 125, y: 20 }), g)).toEqual([1, 2, 5, 6])
    // Inside the gaps only: nothing.
    expect(uniformHits(rectOf({ x: 111, y: 0 }, { x: 119, y: 400 }), g)).toEqual([])
    // Past the last tile (index 9 is row 2, column 1) and the content edge.
    expect(uniformHits(rectOf({ x: 0, y: 230 }, { x: 1000, y: 2000 }), g)).toEqual([8, 9])
  })

  it('maps a rectangle to justified tiles by their own boxes', () => {
    const l = justify(() => 1, 6, 340, 100, 10, 10)
    // Three 100 px squares per row (width 340 − 2·10 padding fits 3 × 100 + 2 × 10).
    expect(l.rows).toBe(2)
    expect(positionedHits(l, rectOf({ x: 100, y: 90 }, { x: 130, y: 130 }))).toEqual([0, 1, 3, 4])
    expect(positionedHits(l, rectOf({ x: 300, y: 0 }, { x: 339, y: 9 }))).toEqual([])
  })

  it('maps the vertical band to list rows below the header', () => {
    // Header 28 px, rows 28 px: row i spans [28 + 28i, 56 + 28i).
    expect(rowHits(rectOf({ x: 0, y: 0 }, { x: 10, y: 20 }), 28, 28, 100)).toEqual([])
    expect(rowHits(rectOf({ x: 0, y: 30 }, { x: 10, y: 84 }), 28, 28, 100)).toEqual([0, 1])
    expect(rowHits(rectOf({ x: 0, y: 80 }, { x: 10, y: 85 }), 28, 28, 100)).toEqual([1, 2])
    expect(rowHits(rectOf({ x: 0, y: 2700 }, { x: 10, y: 9000 }), 28, 28, 100)).toEqual([95, 96, 97, 98, 99])
  })

  it('replaces, adds to or toggles the selection', () => {
    const base = { all: false, ids: new Set([1, 2]), exclude: new Set<number>(), anchor: 0 }
    expect([...marqueeSelection(base, [2, 3], 'replace', 5).ids]).toEqual([2, 3])
    expect([...marqueeSelection(base, [2, 3], 'add', 5).ids].sort()).toEqual([1, 2, 3])
    expect([...marqueeSelection(base, [2, 3], 'toggle', 5).ids].sort()).toEqual([1, 3])
    const all = { all: true, ids: new Set<number>(), exclude: new Set([7, 8]), anchor: null }
    const added = marqueeSelection(all, [7], 'add', 1)
    expect(added.all && [...added.exclude]).toEqual([8])
    expect([...marqueeSelection(all, [8, 9], 'toggle', 1).exclude].sort()).toEqual([7, 9])
  })
})

describe('live map area filter', () => {
  const rating: RuleNode = { field: 'rating', cmp: '>=', value: 3 }
  const area = { west: 10, south: 40, east: 20, north: 50 }

  it('adds, replaces and removes a single area leaf next to other filters', () => {
    const f = withArea({ op: 'and', rules: [rating] }, area)
    expect(f).toEqual({ op: 'and', rules: [rating, { field: 'bbox', cmp: 'in', value: [40, 10, 50, 20] }] })
    expect(areaOf(f)).toEqual(area)
    const moved = withArea(f, { ...area, west: 11 })
    expect(moved && 'rules' in moved && moved.rules).toHaveLength(2)
    expect(withoutArea(moved)).toEqual({ op: 'and', rules: [rating] })
    expect(withArea(withArea(null, area), null)).toBeNull()
    expect(withoutArea(rating)).toBe(rating)
  })

  it('round-trips an area across the antimeridian', () => {
    const pacific = { west: 170, south: -20, east: 190, north: 0 }
    const f = withArea(null, pacific)
    expect(f).toEqual({ op: 'and', rules: [{ field: 'bbox', cmp: 'in', value: [-20, 170, 0, -170] }] })
    expect(areaOf(f)).toEqual(pacific)
  })
})
