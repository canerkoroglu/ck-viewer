import { describe, expect, it } from 'vitest'
import {
  bucketLabel,
  buildTimeline,
  compareGrid,
  fuzzyFilter,
  fuzzyMatch,
  lastAtOrBefore,
  majorKeyOf,
  MAJOR_H,
  MINOR_H,
  nextInfoMode,
  nextPosition,
  rowOfIndex,
  scrubberTicks,
  shuffledOrder,
  shuttle,
  zoomStep
} from '../src/renderer/src/features/viewer/logic'
import { SHORTCUTS, keyLabel } from '../src/renderer/src/features/viewer/shortcuts'
import { t } from '../src/shared/i18n'

const days = [
  { key: '2025-05-12', start: 0, count: 5 },
  { key: '2025-05-10', start: 5, count: 2 },
  { key: '2025-04-30', start: 7, count: 3 },
  { key: '2024-10-02', start: 10, count: 1 },
  { key: 'unknown', start: 11, count: 2 }
]

describe('timeline layout', () => {
  it('opens a month header above day buckets only when the month changes', () => {
    const { rows } = buildTimeline(days, 'day', 3, 100, 4, 10)
    const headers = rows.filter((r) => r.kind !== 'tiles').map((r) => `${r.kind}:${r.key}`)
    expect(headers).toEqual([
      'major:2025-05',
      'minor:2025-05-12',
      'minor:2025-05-10',
      'major:2025-04',
      'minor:2025-04-30',
      'major:2024-10',
      'minor:2024-10-02',
      'minor:unknown'
    ])
  })

  it('splits buckets into rows of `cols` tiles and covers every index exactly once', () => {
    const { rows, height } = buildTimeline(days, 'day', 3, 100, 4, 10)
    const covered: number[] = []
    for (const r of rows) if (r.kind === 'tiles') for (let i = 0; i < r.count; i++) covered.push(r.start + i)
    expect(covered).toEqual(Array.from({ length: 13 }, (_, i) => i))
    // 5 tiles in 3 cols → 2 rows for the first bucket
    expect(rows.filter((r) => r.kind === 'tiles' && r.bucket === 0).map((r) => r.count)).toEqual([3, 2])
    const last = rows[rows.length - 1]
    expect(height).toBe(last.top + last.height + 10)
  })

  it('stacks rows contiguously and records bucket tops', () => {
    const { rows, bucketTops } = buildTimeline(days, 'day', 4, 80, 4, 10)
    for (let i = 1; i < rows.length; i++) expect(rows[i].top).toBe(rows[i - 1].top + rows[i - 1].height)
    expect(bucketTops[0]).toBe(10)
    expect(bucketTops[1]).toBe(10 + MAJOR_H + MINOR_H + 2 * 84)
  })

  it('uses year headers for month buckets and none for year buckets', () => {
    expect(majorKeyOf('2025-05', 'month')).toBe('2025')
    expect(majorKeyOf('2025', 'year')).toBeNull()
    expect(majorKeyOf('unknown', 'day')).toBeNull()
    const { rows } = buildTimeline(
      [
        { key: '2025', start: 0, count: 2 },
        { key: '2024', start: 2, count: 1 }
      ],
      'year',
      5,
      50,
      2
    )
    expect(rows.filter((r) => r.kind === 'major')).toHaveLength(0)
  })

  it('finds the tile row for an index and the row under a scroll offset', () => {
    const { rows } = buildTimeline(days, 'day', 3, 100, 4, 10)
    for (let i = 0; i < 13; i++) {
      const r = rows[rowOfIndex(rows, i)]
      expect(r.kind).toBe('tiles')
      expect(i >= r.start && i < r.start + r.count).toBe(true)
    }
    expect(rowOfIndex(rows, 99)).toBe(-1)
    const tops = rows.map((r) => r.top)
    expect(lastAtOrBefore(tops, 0)).toBe(0)
    expect(lastAtOrBefore(tops, rows[4].top + 1)).toBe(4)
    expect(lastAtOrBefore(tops, 1e9)).toBe(rows.length - 1)
  })
})

describe('scrubber ticks', () => {
  it('emits one label per year and one mark per month, thinned by pixel gap', () => {
    const { bucketTops, height } = buildTimeline(days, 'day', 3, 100, 4, 10)
    const ticks = scrubberTicks(days, bucketTops, height, 1000, 1)
    expect(ticks.years.map((y) => y.label)).toEqual(['2025', '2024'])
    expect(ticks.months.map((m) => m.label)).toEqual(['2025-05', '2025-04', '2024-10'])
    for (const y of ticks.years) expect(y.y).toBeCloseTo((y.offset * 1000) / height)
    // A tiny track drops labels that would overlap.
    expect(scrubberTicks(days, bucketTops, height, 10, 16).years).toHaveLength(1)
    expect(scrubberTicks([], [], 0, 100)).toEqual({ years: [], months: [] })
  })
})

describe('labels', () => {
  it('formats bucket keys', () => {
    expect(bucketLabel('2025', 'minor', 'year', 'en-US')).toBe('2025')
    expect(bucketLabel('2025-05', 'major', 'day', 'en-US')).toBe('May 2025')
    expect(bucketLabel('2025-05-12', 'minor', 'day', 'en-US')).toBe('Mon, May 12')
    expect(bucketLabel('unknown', 'minor', 'day')).toBe('No date')
  })
})

describe('fuzzy matching', () => {
  it('matches subsequences case-insensitively and rejects non-matches', () => {
    expect(fuzzyMatch('tl', 'View as Timeline')).not.toBeNull()
    expect(fuzzyMatch('xyz', 'Settings')).toBeNull()
    expect(fuzzyMatch('', 'anything')?.score).toBe(0)
  })

  it('ranks prefix and word-start matches first', () => {
    const items = ['Toggle Sidebar', 'Start Slideshow', 'Settings: Privacy', 'Show Map']
    const r = fuzzyFilter(items, 'sli', (s) => s).map((x) => x.item)
    expect(r[0]).toBe('Start Slideshow')
    const r2 = fuzzyFilter(['Smaller Thumbnails', 'Settings: AI Models', 'Find Duplicates…'], 'set', (s) => s)
    expect(r2[0].item).toBe('Settings: AI Models')
  })

  it('reports matched positions for highlighting', () => {
    const m = fuzzyMatch('gr', 'View as Grid')!
    expect(m.positions).toEqual([8, 9])
  })

  it('keeps input order for an empty query', () => {
    expect(fuzzyFilter(['b', 'a'], ' ', (s) => s).map((x) => x.item)).toEqual(['b', 'a'])
  })
})

describe('slideshow order', () => {
  it('produces a deterministic permutation with the start photo first', () => {
    const a = shuffledOrder(100, 42, 37)
    expect(a[0]).toBe(37)
    expect([...a].sort((x, y) => x - y)).toEqual(Array.from({ length: 100 }, (_, i) => i))
    expect([...shuffledOrder(100, 42, 37)]).toEqual([...a])
    expect([...shuffledOrder(100, 43, 37)]).not.toEqual([...a])
  })

  it('advances, loops, and stops at the end without loop', () => {
    expect(nextPosition(3, 1, 5, false)).toBe(4)
    expect(nextPosition(4, 1, 5, false)).toBeNull()
    expect(nextPosition(4, 1, 5, true)).toBe(0)
    expect(nextPosition(0, -1, 5, true)).toBe(4)
    expect(nextPosition(0, 1, 0, true)).toBeNull()
  })
})

describe('viewer helpers', () => {
  it('shuttles J/K/L like an NLE', () => {
    expect(shuttle(0, 'l')).toBe(1)
    expect(shuttle(1, 'l')).toBe(2)
    expect(shuttle(8, 'l')).toBe(8)
    expect(shuttle(2, 'j')).toBe(-1)
    expect(shuttle(-1, 'j')).toBe(-2)
    expect(shuttle(-4, 'l')).toBe(1)
    expect(shuttle(4, 'k')).toBe(0)
  })

  it('cycles info overlay none → basic → exif', () => {
    expect(nextInfoMode('none')).toBe('basic')
    expect(nextInfoMode('basic')).toBe('exif')
    expect(nextInfoMode('exif')).toBe('none')
  })

  it('steps zoom within 5 %–1600 %', () => {
    expect(zoomStep(1, 1)).toBe(1.5)
    expect(zoomStep(1, -1)).toBe(0.67)
    expect(zoomStep(0.4, 1)).toBe(0.5)
    expect(zoomStep(16, 1)).toBe(16)
    expect(zoomStep(0.05, -1)).toBe(0.05)
  })

  it('lays out compare panes', () => {
    expect(compareGrid(2)).toEqual({ cols: 2, rows: 1 })
    expect(compareGrid(3)).toEqual({ cols: 3, rows: 1 })
    expect(compareGrid(4)).toEqual({ cols: 2, rows: 2 })
  })
})

describe('shortcut sheet', () => {
  it('renders combos per platform', () => {
    expect(keyLabel('Mod+Shift+S', true)).toBe('⌘⇧S')
    expect(keyLabel('Mod+Shift+S', false)).toBe('Ctrl+Shift+S')
    expect(keyLabel('Mod+-', true)).toBe('⌘-')
    expect(keyLabel('?', true)).toBe('?')
  })

  it('covers every UI_UX §7 scope', () => {
    const scopes = SHORTCUTS.map((g) => t(g.scope))
    for (const s of ['Global', 'Grid / List', 'Viewer', 'Video', 'Tagging', 'People review', 'Map']) expect(scopes).toContain(s)
  })
})
