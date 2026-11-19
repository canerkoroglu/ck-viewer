import { describe, expect, it } from 'vitest'
import { parseEgressRows, summarizeEgress } from '../src/renderer/src/features/settings/privacy'
import { ACCENT_PRESETS, parseAccent, parseThemeMode, readableOn } from '../src/renderer/src/features/settings/appearance'
import { firstPatternProblem, patternLines, sameList } from '../src/renderer/src/features/settings/scan-patterns'

describe('privacy egress log', () => {
  const row = (t: string, host: string, purpose: string, bytes: number) => ({ t, host, purpose, bytes, status: '200' })

  it('drops malformed journal rows', () => {
    const good = row('2026-01-01T10:00:00Z', 'tiles.openfreemap.org', 'map', 100)
    expect(parseEgressRows([good, null, 'x', { ...good, bytes: '9' }, { host: 'a' }])).toEqual([good])
  })

  it('summarizes per host + purpose, newest first', () => {
    const s = summarizeEgress([
      row('2026-01-01T10:00:00Z', 'a.org', 'map', 100),
      row('2026-01-03T10:00:00Z', 'a.org', 'map', 50),
      row('2026-01-02T10:00:00Z', 'a.org', 'model', 7),
      row('2026-01-01T09:00:00Z', 'b.org', 'map', 1)
    ])
    expect(s).toEqual([
      { host: 'a.org', purpose: 'map', n: 2, bytes: 150, last: '2026-01-03T10:00:00Z' },
      { host: 'a.org', purpose: 'model', n: 1, bytes: 7, last: '2026-01-02T10:00:00Z' },
      { host: 'b.org', purpose: 'map', n: 1, bytes: 1, last: '2026-01-01T09:00:00Z' }
    ])
  })

  it('keeps host and purpose apart even when they share text', () => {
    expect(summarizeEgress([row('t1', 'a', 'bc', 1), row('t2', 'ab', 'c', 1)])).toHaveLength(2)
  })
})

describe('appearance', () => {
  it('parses the stored theme mode with a dark default', () => {
    expect(parseThemeMode('light')).toBe('light')
    expect(parseThemeMode('system')).toBe('system')
    expect(parseThemeMode('dark')).toBe('dark')
    expect(parseThemeMode(null)).toBe('dark')
    expect(parseThemeMode('sepia')).toBe('dark')
  })

  it('accepts only #rrggbb accents, lower-cased', () => {
    expect(parseAccent('#FF9F0A')).toBe('#ff9f0a')
    expect(parseAccent(null)).toBe('system')
    expect(parseAccent('#fff')).toBe('system')
    expect(parseAccent('red')).toBe('system')
  })

  it('picks the more readable text colour', () => {
    expect(readableOn('#000000')).toBe('#ffffff')
    expect(readableOn('#ffffff')).toBe('#000000')
    expect(readableOn('#ffd60a')).toBe('#000000')
    expect(readableOn('#5856d6')).toBe('#ffffff')
    for (const p of ACCENT_PRESETS) expect(parseAccent(p.id)).toBe(p.id)
  })
})

describe('scan pattern lists', () => {
  it('compares saved lists by value, so a republished copy does not reset unsaved text', () => {
    const saved = ['.*', 'node_modules']
    expect(sameList(saved, [...saved])).toBe(true)
    expect(sameList(saved, ['.*'])).toBe(false)
    expect(sameList(saved, ['node_modules', '.*'])).toBe(false)
  })

  it('turns the textarea into trimmed, unique lines', () => {
    expect(patternLines(' a \n\nb\na\n')).toEqual(['a', 'b'])
  })

  it('reports the first pattern that would fail validation, by line', () => {
    expect(firstPatternProblem('ok\n# [z-a] comment\n  [z-a]\n{x')).toEqual({ line: 3, pattern: '[z-a]', problem: 'range' })
    expect(firstPatternProblem('{x,y')).toMatchObject({ line: 1, problem: 'brace' })
    expect(firstPatternProblem('*.jpg\n/Archive\n')).toBeNull()
  })
})
