import { describe, expect, it } from 'vitest'
import { DEFAULT_SLIDESHOW_OPTIONS, parseJson, parseRecent, parseSlideshowOptions, pushRecent } from '../src/renderer/src/features/viewer/prefs'
import {
  DEFAULT_PREFS,
  cameraOf,
  clampColWidth,
  columnsFor,
  nextSort,
  parseColPrefs,
  toggleColumn,
  typeOf
} from '../src/renderer/src/features/viewer/listColumns'

describe('stored browsing prefs', () => {
  it('treats missing or corrupt JSON as unset', () => {
    expect(parseJson(null)).toBeUndefined()
    expect(parseJson('{oops')).toBeUndefined()
    expect(parseJson('[1]')).toEqual([1])
  })

  it('falls back field by field for slideshow options', () => {
    expect(parseSlideshowOptions(null)).toEqual(DEFAULT_SLIDESHOW_OPTIONS)
    expect(parseSlideshowOptions('not json')).toEqual(DEFAULT_SLIDESHOW_OPTIONS)
    expect(parseSlideshowOptions('42')).toEqual(DEFAULT_SLIDESHOW_OPTIONS)
    expect(parseSlideshowOptions(JSON.stringify({ interval: 300, shuffle: true, loop: 'yes', transition: 'none' }))).toEqual({
      ...DEFAULT_SLIDESHOW_OPTIONS,
      shuffle: true,
      transition: 'none'
    })
    expect(parseSlideshowOptions(JSON.stringify({ interval: 8, transition: 'wipe', captions: false }))).toEqual({
      ...DEFAULT_SLIDESHOW_OPTIONS,
      interval: 8,
      captions: false
    })
  })

  it('keeps palette recents as a capped most-recent-first list', () => {
    expect(parseRecent('{"a":1}')).toEqual([])
    expect(parseRecent('["a",2]')).toEqual([])
    expect(parseRecent('["a","b"]')).toEqual(['a', 'b'])
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b'])
  })
})

describe('list columns', () => {
  it('validates stored column prefs', () => {
    expect(parseColPrefs(null)).toBe(DEFAULT_PREFS)
    expect(parseColPrefs('{"visible":[]}')).toBe(DEFAULT_PREFS)
    expect(parseColPrefs('{"visible":["bogus",3]}')).toBe(DEFAULT_PREFS)
    expect(parseColPrefs(JSON.stringify({ visible: ['name', 'bogus', 'iso'], widths: { name: 300, iso: 5, bogus: 100, lens: 2000 } }))).toEqual({
      visible: ['name', 'iso'],
      widths: { name: 300 }
    })
    expect(parseColPrefs(JSON.stringify({ visible: ['name'], widths: [400] }))).toEqual({ visible: ['name'], widths: {} })
  })

  it('toggles columns back into canonical order', () => {
    expect(toggleColumn(['name', 'size'], 'size')).toEqual(['name'])
    expect(toggleColumn(['size', 'name'], 'taken')).toEqual(['name', 'taken', 'size'])
    expect(columnsFor(['size', 'name']).map((c) => c.id)).toEqual(['size', 'name'])
    expect([clampColWidth(10), clampColWidth(5000), clampColWidth(120)]).toEqual([30, 1000, 120])
  })

  it('flips the direction on the same key and picks a natural first direction', () => {
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextSort({ key: 'rating', dir: 'desc' }, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort(null, 'taken')).toEqual({ key: 'taken', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'asc' }, 'taken')).toEqual({ key: 'taken', dir: 'desc' })
    expect(nextSort(null, 'size')).toEqual({ key: 'size', dir: 'desc' })
  })

  it('formats camera and type cells', () => {
    expect(cameraOf({ make: 'Canon', model: 'Canon EOS R5' })).toBe('Canon EOS R5')
    expect(cameraOf({ make: 'NIKON CORPORATION', model: 'Z 6' })).toBe('NIKON CORPORATION Z 6')
    expect(cameraOf({ make: 'Apple', model: null })).toBe('Apple')
    expect(typeOf({ fmt: 'cr3', mt: 'raw' })).toBe('CR3 · RAW')
    expect(typeOf({ fmt: 'mov', mt: 'video' })).toBe('MOV · Video')
    expect(typeOf({ fmt: 'jpg', mt: 'image' })).toBe('JPG')
  })
})
