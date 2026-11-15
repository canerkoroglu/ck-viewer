import { describe, expect, it } from 'vitest'
import { parseUiPrefs } from '../src/renderer/src/stores/uiPrefs'

describe('window UI preferences (ck.ui)', () => {
  it('uses defaults for missing or corrupt storage', () => {
    for (const raw of [null, '', 'not json', '[]', '42', 'null']) {
      const p = parseUiPrefs(raw)
      expect(p).toEqual({
        sidebar: true,
        inspector: true,
        tileOverlays: 'always',
        showNames: false,
        hoverScrub: true,
        previewPane: 'off',
        previewSize: 420,
        stepAll: false,
        general: { layout: 'grid', sort: null, tileStyle: 'square', thumbSize: 180 }
      })
    }
  })

  it('keeps valid fields and drops only the invalid ones', () => {
    const p = parseUiPrefs(
      JSON.stringify({ sidebar: false, inspector: 'yes', tileOverlays: 'hover', previewPane: 'sideways', previewSize: 9000, stepAll: true })
    )
    expect(p.sidebar).toBe(false)
    expect(p.inspector).toBe(true)
    expect(p.tileOverlays).toBe('hover')
    expect(p.previewPane).toBe('off')
    expect(p.previewSize).toBe(1400)
    expect(p.stepAll).toBe(true)
  })

  it('derives the general view from older top-level fields', () => {
    expect(parseUiPrefs(JSON.stringify({ square: false, layout: 'list', thumbSize: 30.4 })).general).toEqual({
      layout: 'list',
      sort: null,
      tileStyle: 'fit',
      thumbSize: 64
    })
    expect(parseUiPrefs(JSON.stringify({ tileStyle: 'masonry', thumbSize: 250.6 })).general).toEqual({
      layout: 'grid',
      sort: null,
      tileStyle: 'masonry',
      thumbSize: 251
    })
  })

  it('validates the stored general view per field', () => {
    const general = { layout: 'timeline', sort: { key: 'taken', dir: 'desc' }, tileStyle: 'bogus', thumbSize: 999 }
    expect(parseUiPrefs(JSON.stringify({ tileStyle: 'justified', general })).general).toEqual({
      layout: 'timeline',
      sort: { key: 'taken', dir: 'desc' },
      tileStyle: 'justified',
      thumbSize: 480
    })
    expect(parseUiPrefs(JSON.stringify({ general: { sort: { key: 'nope', dir: 'up' } } })).general.sort).toBeNull()
  })
})
