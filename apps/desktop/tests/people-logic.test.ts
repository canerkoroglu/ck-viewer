import { describe, expect, it } from 'vitest'
import {
  ageText,
  clickSelect,
  cullingKey,
  dropSummary,
  pct,
  personToken,
  pickOptions,
  pickPerson,
  pruneSelection,
  reviewKey,
  reviewStep,
  type Keyish
} from '../src/renderer/src/features/people/logic'

/** People feature helpers: name picker options, face selection, review queue steps, key bindings, search tokens. */

const key = (k: string, mods: Partial<Omit<Keyish, 'key'>> = {}): Keyish => ({
  key: k,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods
})

describe('pct', () => {
  it('formats a 0..1 value as a whole percentage, dash for missing', () => {
    expect(pct(0.876)).toBe('88%')
    expect(pct(0)).toBe('0%')
    expect(pct(null)).toBe('—')
    expect(pct(undefined)).toBe('—')
  })
})

describe('pickOptions', () => {
  const list = [
    { id: 1, name: 'Ann' },
    { id: 2, name: 'Annika' }
  ]
  it('offers "create" for new text, not for an exact (case-insensitive) match', () => {
    expect(pickOptions(list, ' ann ')).toEqual([
      { personId: 1, name: 'Ann' },
      { personId: 2, name: 'Annika' }
    ])
    expect(pickOptions(list, 'Anna').at(-1)).toEqual({ name: 'Anna' })
    expect(pickOptions([], '  ')).toEqual([])
  })
})

describe('face selection', () => {
  const ids = [10, 11, 12, 13]
  it('toggles and re-anchors on a plain click', () => {
    const a = clickSelect(new Set(), null, ids, 1, false)
    expect([...a.sel]).toEqual([11])
    expect(a.anchor).toBe(1)
    const b = clickSelect(a.sel, a.anchor, ids, 1, false)
    expect([...b.sel]).toEqual([])
  })
  it('adds the anchored range on shift-click, keeping the anchor', () => {
    const r = clickSelect(new Set([11]), 1, ids, 3, true)
    expect([...r.sel].sort()).toEqual([11, 12, 13])
    expect(r.anchor).toBe(1)
    expect([...clickSelect(new Set(), null, ids, 2, true).sel]).toEqual([12])
  })
  it('prunes faces that left the list, returning the same set when nothing changed', () => {
    const sel = new Set([10, 12])
    expect(pruneSelection(sel, ids)).toBe(sel)
    expect([...pruneSelection(sel, [12, 13])]).toEqual([12])
  })
})

describe('review queue', () => {
  it('prefers the wanted person when queued', () => {
    const q = [{ personId: 3 }, { personId: 5 }]
    expect(pickPerson(q, 5)).toBe(5)
    expect(pickPerson(q, 9)).toBe(3)
    expect(pickPerson(q, null)).toBe(3)
    expect(pickPerson([], 3)).toBeNull()
  })
  it('removes decided faces and moves on after skips', () => {
    expect(reviewStep(['a', 'b', 'c'], 2, true)).toEqual({ faces: ['a', 'b'], idx: 1, done: false })
    expect(reviewStep(['a', 'b', 'c'], 0, true)).toEqual({ faces: ['b', 'c'], idx: 0, done: false })
    expect(reviewStep(['a'], 0, true)).toMatchObject({ faces: [], done: true })
    const faces = ['a', 'b']
    expect(reviewStep(faces, 0, false)).toEqual({ faces, idx: 1, done: false })
    expect(reviewStep(faces, 1, false).done).toBe(true)
  })
})

describe('key bindings', () => {
  it('maps review keys', () => {
    expect(reviewKey(key('y'))).toBe('accept')
    expect(reviewKey(key('Y', { shiftKey: true }))).toBe('acceptAll')
    expect(reviewKey(key('n'))).toBe('reject')
    expect(reviewKey(key('s'))).toBe('skip')
    expect(reviewKey(key('ArrowRight'))).toBe('next')
    expect(reviewKey(key('ArrowLeft'))).toBe('prev')
    expect(reviewKey(key('y', { metaKey: true }))).toBeNull()
    expect(reviewKey(key('y', { altKey: true }))).toBeNull()
    expect(reviewKey(key('x'))).toBeNull()
  })
  it('maps focus-check keys (Alt allowed, Cmd/Ctrl not)', () => {
    expect(cullingKey(key('ArrowDown'))).toBe(1)
    expect(cullingKey(key('ArrowUp'))).toBe(-1)
    expect(cullingKey(key('PageDown'))).toBe(5)
    expect(cullingKey(key('PageUp'))).toBe(-5)
    expect(cullingKey(key(' '))).toBe('open')
    expect(cullingKey(key('Enter', { altKey: true }))).toBe('open')
    expect(cullingKey(key('ArrowDown', { ctrlKey: true }))).toBeNull()
    expect(cullingKey(key('a'))).toBeNull()
  })
})

describe('personToken', () => {
  it('completes person filters and plain names from the last token', () => {
    const a = personToken('beach person:"An')
    expect(a?.query).toBe('An')
    expect(a?.insert('Ann "Jr"')).toBe('person:"Ann Jr"')
    expect(personToken('-person:Bo')?.insert('Bob')).toBe('-person:"Bob"')
    expect(personToken('person:')?.query).toBe('')
    expect(personToken('ann')?.query).toBe('ann')
    expect(personToken('beach a')).toBeNull()
  })

  it('completes the last item of a comma list (OR)', () => {
    const t = personToken('beach person:"Ann",Bo')
    expect(t?.query).toBe('Bo')
    expect(t?.insert('Bob')).toBe('person:"Ann","Bob"')
    expect(personToken('-person:Ann,')?.insert('Cleo')).toBe('-person:Ann,"Cleo"')
  })
})

describe('ageText', () => {
  const at = Date.UTC(2026, 5, 15) // 2026-06-15, local wall-clock as UTC
  it('counts whole years and marks partial birth dates', () => {
    expect(ageText('2019-06-15', at)).toBe('7')
    expect(ageText('2019-06-16', at)).toBe('6')
    expect(ageText('2019-07-01', at)).toBe('6')
    expect(ageText('2019-06', at)).toBe('about 7')
    expect(ageText('2019-05', at)).toBe('7')
    expect(ageText('2019', at)).toBe('about 7')
    expect(ageText('2027-01-01', at)).toBeNull()
    expect(ageText(null, at)).toBeNull()
    expect(ageText('2019-06-15', null)).toBeNull()
  })
})

describe('dropSummary', () => {
  it('summarises assigned, already and to-pick photos', () => {
    expect(dropSummary('Ann', { assigned: 2, already: 1, ambiguous: [5] })).toBe(
      'Added 2 photos to “Ann” · 1 photo already showed Ann · pick Ann’s face in 1 photo'
    )
    expect(dropSummary('Ann', { assigned: 0, already: 0, ambiguous: [5, 6] })).toBe('Pick Ann’s face in 2 photos')
  })
})
