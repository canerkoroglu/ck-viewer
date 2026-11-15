import { describe, expect, it } from 'vitest'
import { advanceIndex, cullKey, parseCullPrefs, upcomingIndices, type Mark } from '../src/renderer/src/features/cull/logic'
import { AUTO_ZOOM, containPoint, focusTone, sharpnessLevel, zoomTarget } from '../src/renderer/src/features/cull/focus'

/** Culling helpers: review-order navigation, key bindings, stored prefs, zoom targets and sharpness grading. */

const ids = [10, 11, 12, 13, 14]

describe('review order', () => {
  const marks: Record<number, Mark> = { 11: 'pick', 13: 'skip' }

  it('advances to the next photo, or the next unreviewed one wrapping around', () => {
    expect(advanceIndex(ids, marks, 0, false)).toBe(1)
    expect(advanceIndex(ids, marks, 0, true)).toBe(2)
    expect(advanceIndex(ids, marks, 4, false)).toBe(-1)
    expect(advanceIndex(ids, marks, 4, true)).toBe(0)
    expect(advanceIndex(ids, { 10: 'pick', 11: 'pick', 12: 'reject', 13: 'skip', 14: 'pick' }, 2, true)).toBe(-1)
  })

  it('lists the photos to pre-load', () => {
    expect(upcomingIndices(ids, marks, 0, false)).toEqual([1, 2])
    expect(upcomingIndices(ids, marks, 0, true)).toEqual([2, 4])
    expect(upcomingIndices(ids, marks, 3, false)).toEqual([4])
    expect(upcomingIndices(ids, marks, 0, false, 3)).toEqual([1, 2, 3])
  })
})

describe('culling keys', () => {
  it('maps flags, navigation and rating', () => {
    expect(cullKey('ArrowUp')).toEqual({ cmd: { kind: 'flag', flag: 'pick' }, prevent: true })
    expect(cullKey('P')?.cmd).toEqual({ kind: 'flag', flag: 'pick' })
    expect(cullKey('x')?.cmd).toEqual({ kind: 'flag', flag: 'reject' })
    expect(cullKey('ArrowRight')?.cmd.kind).toBe('skip')
    expect(cullKey('ArrowLeft')?.cmd.kind).toBe('back')
    expect(cullKey('3')).toEqual({ cmd: { kind: 'rate', rating: 3 }, prevent: true })
    expect(cullKey('Home')?.cmd.kind).toBe('first')
    expect(cullKey('End')?.cmd.kind).toBe('last')
    expect(cullKey('Enter')?.cmd.kind).toBe('open')
    expect(cullKey('Escape')?.cmd.kind).toBe('escape')
  })

  it('keeps the default action of U and Z, ignores other keys', () => {
    expect(cullKey('u')).toEqual({ cmd: { kind: 'unflag' }, prevent: false })
    expect(cullKey('Z')).toEqual({ cmd: { kind: 'zoom' }, prevent: false })
    expect(cullKey('6')).toBeNull()
    expect(cullKey('a')).toBeNull()
  })
})

describe('stored preferences', () => {
  it('defaults to auto-advance on, only-unreviewed off', () => {
    const defaults = { autoAdvance: true, onlyUnreviewed: false }
    expect(parseCullPrefs(null)).toEqual(defaults)
    expect(parseCullPrefs('not json')).toEqual(defaults)
    expect(parseCullPrefs('null')).toEqual(defaults)
    expect(parseCullPrefs('[1]')).toEqual(defaults)
  })

  it('reads stored values, ignoring malformed fields', () => {
    expect(parseCullPrefs('{"autoAdvance":false,"onlyUnreviewed":true}')).toEqual({ autoAdvance: false, onlyUnreviewed: true })
    expect(parseCullPrefs('{"autoAdvance":"no","onlyUnreviewed":true}')).toEqual({ autoAdvance: true, onlyUnreviewed: true })
  })
})

describe('zoom target', () => {
  const box = (x: number, y: number) => ({ x, y, w: 0.2, h: 0.2 })

  it('uses the clicked point, else the sharpest measured face, else the centre', () => {
    expect(zoomTarget(null, [])).toBeNull()
    expect(zoomTarget({ x: 0.3, y: 0.7 }, [])).toEqual({ x: 0.3, y: 0.7 })
    const faces = [
      { focus: 0.4, box: box(0, 0) },
      { focus: null, box: box(0.4, 0.4) },
      { focus: 0.9, box: box(0.6, 0.2) }
    ]
    const t = zoomTarget(AUTO_ZOOM, faces)
    expect(t?.x).toBeCloseTo(0.7)
    expect(t?.y).toBeCloseTo(0.3)
    expect(zoomTarget(AUTO_ZOOM, [{ focus: null, box: box(0, 0) }])).toEqual({ x: 0.5, y: 0.5 })
    expect(zoomTarget(AUTO_ZOOM, undefined)).toEqual({ x: 0.5, y: 0.5 })
  })

  it('maps clicks on a letterboxed image', () => {
    // 200×100 image shown in a 200×200 box at (10, 20): image rows 70–170 on screen.
    const rect = { left: 10, top: 20, width: 200, height: 200 }
    const natural = { w: 200, h: 100 }
    expect(containPoint(rect, natural, { x: 110, y: 120 })).toEqual({ x: 0.5, y: 0.5 })
    expect(containPoint(rect, natural, { x: 10, y: 70 })).toEqual({ x: 0, y: 0 })
    expect(containPoint(rect, natural, { x: 110, y: 40 })).toBeNull()
  })
})

describe('sharpness grading', () => {
  it('grades whole-image sharpness and focus bars', () => {
    expect(sharpnessLevel(null)).toBe('none')
    expect(sharpnessLevel(39)).toBe('blurry')
    expect(sharpnessLevel(40)).toBe('soft')
    expect(sharpnessLevel(120)).toBe('sharp')
    expect(focusTone(0.75)).toBe('ok')
    expect(focusTone(0.45)).toBe('warn')
    expect(focusTone(0.44)).toBe('err')
  })
})
