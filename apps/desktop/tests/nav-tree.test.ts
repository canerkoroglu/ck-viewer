import { describe, expect, it } from 'vitest'
import { parseYearQuery, stepIndex, stepOrdinal, stepsSelection, treeKey, typeahead, type TreeItem } from '../src/renderer/src/features/goto/logic'

// Library
//   All Photos
// Folders
//   Photos (expanded)
//     2024 (expanded)
//       Italy
//       Japan (collapsed)
//     2025 (collapsed)
//   Archive (leaf)
const tree: TreeItem[] = [
  { level: 1, expanded: null, label: 'All Photos' },
  { level: 1, expanded: true, label: 'Photos' },
  { level: 2, expanded: true, label: '2024' },
  { level: 3, expanded: null, label: 'Italy' },
  { level: 3, expanded: false, label: 'Japan' },
  { level: 2, expanded: false, label: '2025' },
  { level: 1, expanded: null, label: 'Archive' }
]

describe('sidebar tree keyboard model', () => {
  it('↑/↓ move between visible items and stop at the ends', () => {
    expect(treeKey(tree, 0, 'ArrowDown')).toEqual({ type: 'focus', index: 1 })
    expect(treeKey(tree, 3, 'ArrowUp')).toEqual({ type: 'focus', index: 2 })
    expect(treeKey(tree, 6, 'ArrowDown')).toEqual({ type: 'none' })
    expect(treeKey(tree, 0, 'ArrowUp')).toEqual({ type: 'none' })
    expect(treeKey(tree, -1, 'ArrowDown')).toEqual({ type: 'focus', index: 0 })
  })

  it('Home / End jump to the first / last item', () => {
    expect(treeKey(tree, 4, 'Home')).toEqual({ type: 'focus', index: 0 })
    expect(treeKey(tree, 1, 'End')).toEqual({ type: 'focus', index: 6 })
  })

  it('→ expands a collapsed node, enters an expanded one, ignores leaves', () => {
    expect(treeKey(tree, 4, 'ArrowRight')).toEqual({ type: 'expand', index: 4 })
    expect(treeKey(tree, 2, 'ArrowRight')).toEqual({ type: 'focus', index: 3 })
    expect(treeKey(tree, 3, 'ArrowRight')).toEqual({ type: 'none' })
  })

  it('← collapses an expanded node, otherwise moves to the parent', () => {
    expect(treeKey(tree, 2, 'ArrowLeft')).toEqual({ type: 'collapse', index: 2 })
    expect(treeKey(tree, 4, 'ArrowLeft')).toEqual({ type: 'focus', index: 2 })
    expect(treeKey(tree, 5, 'ArrowLeft')).toEqual({ type: 'focus', index: 1 })
    expect(treeKey(tree, 6, 'ArrowLeft')).toEqual({ type: 'none' })
  })

  it('Enter / Space activate', () => {
    expect(treeKey(tree, 3, 'Enter')).toEqual({ type: 'activate', index: 3 })
    expect(treeKey(tree, 5, ' ')).toEqual({ type: 'activate', index: 5 })
  })

  it('type-ahead finds the next match, cycles on a repeated letter, refines with more letters', () => {
    const labels = ['All Photos', 'Archive', 'Albums', 'Été 2023', 'Italy', 'Iceland']
    expect(typeahead(labels, 0, 'a')).toBe(1)
    expect(typeahead(labels, 1, 'aa')).toBe(2)
    expect(typeahead(labels, 2, 'aaa')).toBe(0)
    expect(typeahead(labels, 0, 'al')).toBe(0)
    expect(typeahead(labels, 0, 'alb')).toBe(2)
    expect(typeahead(labels, 0, 'ete')).toBe(3)
    expect(typeahead(labels, 4, 'i')).toBe(5)
    expect(typeahead(labels, 0, 'zz')).toBe(-1)
  })
})

describe('selection-only stepping', () => {
  const positions = [2, 5, 9, 14]

  it('steps within the selection from a selected position', () => {
    expect(stepIndex(positions, 5, 1)).toBe(9)
    expect(stepIndex(positions, 5, -1)).toBe(2)
    expect(stepIndex(positions, 14, 1)).toBe(14)
    expect(stepIndex(positions, 2, -1)).toBe(2)
  })

  it('from an unselected position moves to the nearest selected one in the direction of travel', () => {
    expect(stepIndex(positions, 6, 1)).toBe(9)
    expect(stepIndex(positions, 6, -1)).toBe(5)
    expect(stepIndex(positions, 0, -1)).toBe(2)
    expect(stepIndex(positions, 20, 1)).toBe(14)
  })

  it('Home / End go to the first / last selected', () => {
    expect(stepIndex(positions, 9, -1e9)).toBe(2)
    expect(stepIndex(positions, 9, 1e9)).toBe(14)
  })

  it('reports "k / n selected" ordinals', () => {
    expect(stepOrdinal(positions, 9)).toBe(3)
    expect(stepOrdinal(positions, 10)).toBe(0)
  })

  it('only steps through the selection with 2+ selected and not "step through all"', () => {
    expect(stepsSelection(0, false)).toBe(false)
    expect(stepsSelection(1, false)).toBe(false)
    expect(stepsSelection(2, false)).toBe(true)
    expect(stepsSelection(12, true)).toBe(false)
  })
})

describe('go-to date parsing', () => {
  it('parses years and months', () => {
    expect(parseYearQuery('2024')).toEqual({ year: 2024 })
    expect(parseYearQuery('2024-05')).toEqual({ year: 2024, month: 5 })
    expect(parseYearQuery('2024/5')).toEqual({ year: 2024, month: 5 })
    expect(parseYearQuery('May 2024')).toEqual({ year: 2024, month: 5 })
    expect(parseYearQuery('2024 october')).toEqual({ year: 2024, month: 10 })
  })
  it('rejects non-dates', () => {
    expect(parseYearQuery('2024-13')).toBeNull()
    expect(parseYearQuery('italy')).toBeNull()
    expect(parseYearQuery('123')).toBeNull()
  })
})
