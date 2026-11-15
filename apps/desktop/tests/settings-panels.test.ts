import { describe, expect, it } from 'vitest'
import { parseEgressRows, summarizeEgress } from '../src/renderer/src/features/settings/privacy'
import { ACCENT_PRESETS, parseAccent, parseThemeMode, readableOn } from '../src/renderer/src/features/settings/appearance'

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
