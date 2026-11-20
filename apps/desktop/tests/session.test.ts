import { describe, expect, it } from 'vitest'
import type { Source } from '@shared/query'
import type { ViewPrefs } from '@shared/contract/settings'
import { setLocale } from '@shared/i18n'
import {
  localizedNavLabel,
  parseSession,
  prefsFor,
  rememberPrefs,
  samePrefs,
  serializeSession,
  SESSION_MAX_SELECTION,
  sourceKey,
  startupPlan,
  type SessionInput,
  type ViewMemory
} from '../src/renderer/src/stores/session'

const base = (over: Partial<SessionInput> = {}): SessionInput => ({
  nav: { view: 'browse', source: { kind: 'folder', id: 7, recursive: true }, label: '2025 Italy' },
  layout: 'grid',
  sort: { key: 'name', dir: 'asc' },
  filters: { field: 'rating', cmp: '>=', value: 3 },
  search: 'rome',
  focusId: 42,
  sel: { all: false, ids: new Set([42, 43]), exclude: new Set() },
  anchorId: null,
  ...over
})

describe('session serialise / restore', () => {
  it('round-trips navigation, layout, sort, filters, search, focus and selection', () => {
    const snap = serializeSession(base(), 1000)
    const back = parseSession(JSON.stringify(snap))
    expect(back).toEqual(snap)
    expect(back?.nav).toEqual({ view: 'browse', source: { kind: 'folder', id: 7, recursive: true }, label: '2025 Italy' })
    expect(back?.sel).toEqual({ all: false, ids: [42, 43], exclude: [] })
    // Nothing else to scroll to: the focused photo is the anchor.
    expect(back?.anchorId).toBe(42)
    expect(back?.savedAt).toBe(1000)
  })

  it('keeps an explicit scroll anchor and view params', () => {
    const snap = serializeSession(
      base({
        focusId: null,
        anchorId: 9,
        sel: { all: false, ids: [], exclude: [] },
        nav: { view: 'person', source: { kind: 'person', id: 3 }, label: 'Anna', params: { personId: 3 } }
      })
    )
    const back = parseSession(JSON.stringify(snap))!
    expect(back.anchorId).toBe(9)
    expect(back.focusId).toBeNull()
    expect(back.sel).toBeNull()
    expect(back.nav.params).toEqual({ personId: 3 })
  })

  it('saves select-all as a descriptor and drops huge explicit selections', () => {
    const all = serializeSession(base({ sel: { all: true, ids: [], exclude: [5, 6] } }))
    expect(all.sel).toEqual({ all: true, ids: [], exclude: [5, 6] })
    const many = Array.from({ length: SESSION_MAX_SELECTION + 1 }, (_, i) => i + 1)
    const big = serializeSession(base({ sel: { all: false, ids: many, exclude: [] } }))
    expect(big.sel).toBeNull()
    expect(parseSession(JSON.stringify(big))).not.toBeNull()
    const exactly = serializeSession(base({ sel: { all: false, ids: many.slice(0, SESSION_MAX_SELECTION), exclude: [] } }))
    expect(exactly.sel?.ids).toHaveLength(SESSION_MAX_SELECTION)
  })

  it('restores huge id-list sources as All Photos and drops non-serialisable params', () => {
    const ids = Array.from({ length: 6000 }, (_, i) => i + 1)
    const snap = serializeSession(base({ nav: { view: 'browse', source: { kind: 'ids', ids }, label: 'Selection' } }))
    expect(snap.nav).toEqual({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: 'All Photos' })
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const odd = serializeSession(base({ nav: { view: 'browse', source: { kind: 'root', id: 1 }, label: 'Photos', params: cyclic } }))
    expect(odd.nav.params).toBeUndefined()
  })

  it('rejects missing, corrupt and foreign data', () => {
    expect(parseSession(null)).toBeNull()
    expect(parseSession('{not json')).toBeNull()
    expect(parseSession(JSON.stringify({ v: 2 }))).toBeNull()
    const snap = serializeSession(base())
    expect(parseSession(JSON.stringify({ ...snap, nav: { ...snap.nav, view: 'nope' } }))).toBeNull()
    expect(parseSession(JSON.stringify({ ...snap, layout: 'cards' }))).toBeNull()
  })

  it('chooses the start screen', () => {
    const snap = parseSession(JSON.stringify(serializeSession(base())))
    expect(startupPlan('last', snap)).toEqual({ kind: 'session', snap })
    expect(startupPlan('last', null)).toBeNull()
    expect(startupPlan('browse', snap)).toBeNull()
    expect(startupPlan('memories', snap)).toEqual({ kind: 'memories' })
  })
})

const prefs = (over: Partial<ViewPrefs> = {}): ViewPrefs => ({ layout: 'grid', sort: null, tileStyle: 'square', thumbSize: 180, ...over })

describe('per-source view memory', () => {
  it('keys folders and roots only, ignoring recursion', () => {
    const a: Source = { kind: 'folder', id: 7, recursive: true }
    const b: Source = { kind: 'folder', id: 7, recursive: false }
    expect(sourceKey(a)).toBe('{"kind":"folder","id":7}')
    expect(sourceKey(b)).toBe(sourceKey(a))
    expect(sourceKey({ kind: 'root', id: 7 })).toBe('{"kind":"root","id":7}')
    expect(sourceKey({ kind: 'root', id: 7 })).not.toBe(sourceKey(a))
    expect(sourceKey({ kind: 'builtin', key: 'all' })).toBeNull()
    expect(sourceKey({ kind: 'album', id: 7 })).toBeNull()
  })

  it('opens a folder with its own options, else the folder default, else the general options', () => {
    const general = prefs({ thumbSize: 200 })
    const def = prefs({ layout: 'list', sort: { key: 'name', dir: 'asc' } })
    const memory: ViewMemory = { '{"kind":"folder","id":1}': { ...prefs({ tileStyle: 'justified', thumbSize: 260 }), at: 5 } }
    expect(prefsFor({ kind: 'folder', id: 1, recursive: true }, memory, def, general)).toEqual(prefs({ tileStyle: 'justified', thumbSize: 260 }))
    expect(prefsFor({ kind: 'folder', id: 2, recursive: true }, memory, def, general)).toEqual(def)
    expect(prefsFor({ kind: 'folder', id: 2, recursive: true }, memory, null, general)).toEqual(general)
    // Non-folder sources never use folder memory or the folder default.
    expect(prefsFor({ kind: 'builtin', key: 'favorites' }, memory, def, general)).toEqual(general)
  })

  it('remembers changes and drops the least recently changed past the cap', () => {
    let m: ViewMemory = {}
    m = rememberPrefs(m, 'a', prefs({ thumbSize: 100 }), 1, 2)
    m = rememberPrefs(m, 'b', prefs({ thumbSize: 120 }), 2, 2)
    m = rememberPrefs(m, 'a', prefs({ thumbSize: 140 }), 3, 2)
    m = rememberPrefs(m, 'c', prefs({ thumbSize: 160 }), 4, 2)
    expect(Object.keys(m).sort()).toEqual(['a', 'c'])
    expect(m.a).toEqual({ ...prefs({ thumbSize: 140 }), at: 3 })
  })

  it('compares options including sort direction', () => {
    expect(samePrefs(prefs(), prefs())).toBe(true)
    expect(samePrefs(prefs({ sort: { key: 'taken', dir: 'asc' } }), prefs({ sort: { key: 'taken', dir: 'desc' } }))).toBe(false)
    expect(samePrefs(prefs({ sort: null }), prefs({ sort: { key: 'taken', dir: 'desc' } }))).toBe(false)
    expect(samePrefs(prefs({ layout: 'list' }), prefs())).toBe(false)
  })
})

describe('restored labels', () => {
  it('shows built-in places in the current language and keeps user content labels', () => {
    setLocale('tr')
    try {
      expect(localizedNavLabel({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: 'All Photos' })).toBe('Tüm Fotoğraflar')
      expect(localizedNavLabel({ view: 'map', source: { kind: 'builtin', key: 'all' }, label: 'Map' })).toBe('Harita')
      expect(localizedNavLabel({ view: 'browse', source: { kind: 'folder', id: 7, recursive: true }, label: 'Favorites' })).toBe('Favorites')
    } finally {
      setLocale('en')
    }
    expect(localizedNavLabel({ view: 'browse', source: { kind: 'builtin', key: 'all' }, label: 'Tüm Fotoğraflar' })).toBe('All Photos')
  })
})
