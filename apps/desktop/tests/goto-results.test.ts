import { describe, expect, it } from 'vitest'
import type { FolderHitDTO } from '../src/shared/contract'
import type { AlbumDTO, SmartAlbumDTO, TagDTO } from '../src/shared/contract/tags'
import type { PersonDTO } from '../src/shared/contract/people'
import type { EventDTO } from '../src/shared/contract/events'
import type { RootDTO } from '../src/shared/types'
import { buildCandidates, describeSaved, type CandidateSources } from '../src/renderer/src/features/goto/candidates'
import { parseRecent, withRecent } from '../src/renderer/src/features/goto/recent'
import { foldKey, prepareQuery, scoreFolder } from '../src/shared/folders'
import { buildItems, EMPTY_LOADED, liveRecent, type Dest, type ItemsInput, type Loaded } from '../src/renderer/src/features/goto/results'
import { monthLabel, type SavedSearch } from '../src/renderer/src/features/goto/saved'

const NOW = new Date(2025, 0, 8, 15, 0)

const root = (id: number, over: Partial<RootDTO> = {}): RootDTO => ({
  id,
  path: `/Volumes/R${id}`,
  name: `R${id}`,
  status: 'online',
  watch: true,
  facesEnabled: true,
  photoCount: 10,
  lastScanAt: null,
  ...over
})
const album = (id: number, name: string, kind: AlbumDTO['kind'] = 'album'): AlbumDTO => ({
  id,
  parentId: null,
  kind,
  name,
  count: 3,
  coverPhotoId: null,
  position: 0,
  source: null
})
const smart = (id: number, name: string): SmartAlbumDTO => ({
  id,
  name,
  rule: { field: 'rating', cmp: '>=', value: 4 },
  parentAlbumId: null,
  position: 0,
  count: 7
})
const person = (id: number, name: string, photoCount: number, hidden = false): PersonDTO => ({
  id,
  name,
  coverFaceId: null,
  faceCount: photoCount,
  photoCount,
  hidden,
  birthDate: null,
  suggestions: 0
})
const tag = (id: number, path: string, synonyms: string[] = []): TagDTO => ({
  id,
  parentId: null,
  name: path.split('|').pop() ?? path,
  path,
  kind: 'user',
  color: null,
  synonyms,
  exportable: true,
  count: 2
})
const event = (id: number, title: string, kind: EventDTO['kind']): EventDTO => ({
  id,
  kind,
  title,
  userTitle: false,
  autoTitle: null,
  start: Date.UTC(2025, 4, 3),
  end: Date.UTC(2025, 4, 9),
  dayCount: 7,
  photoCount: 40,
  coverPhotoId: null,
  coverTv: 0,
  countryCode: null,
  country: null,
  placeName: null,
  center: null,
  distanceKm: null
})
const saved = (id: string, name: string, smartId: number | null, over: Partial<SavedSearch> = {}): SavedSearch => ({
  id,
  name,
  smartId,
  source: { kind: 'builtin', key: 'all' },
  rules: null,
  text: '',
  createdAt: 0,
  ...over
})
const sources = (over: Partial<CandidateSources> = {}): CandidateSources => ({ saved: [], lastImport: null, now: NOW, ...over })
const hit = (folderId: number, label: string, score: number, relPath = label): FolderHitDTO => ({
  source: { kind: 'folder', id: folderId, recursive: true },
  label,
  rootId: 1,
  folderId,
  ancestors: [],
  crumbs: [],
  path: `/Volumes/R1/${relPath}`,
  photoCount: 5,
  relPath,
  rootName: 'R1',
  score
})
const dest = (key: string, over: Partial<Dest> = {}): Dest => ({ key, group: 'Album', label: key, view: 'browse', source: { kind: 'album', id: 1 }, ...over })
const input = (over: Partial<ItemsInput> = {}): ItemsInput => ({
  text: '',
  data: EMPTY_LOADED,
  loaded: true,
  folders: { q: '', hits: [] },
  path: null,
  recent: [],
  save: null,
  ...over
})

describe('buildCandidates', () => {
  it('lists saved searches first and hides smart albums that back one', () => {
    const d = buildCandidates(
      sources({ smart: [smart(1, 'Backed'), smart(2, 'Free')], saved: [saved('a', 'Mine', 1)], albums: [album(5, 'Trip'), album(6, 'Group', 'folder')] })
    )
    expect(d.searches[0].dest).toMatchObject({ key: 'saved:a', label: 'Mine', sub: 'Saved search · smart album', count: 7 })
    expect(d.searches[0].entry?.id).toBe('a')
    expect(d.list.slice(0, d.searches.length)).toEqual(d.searches)
    const keys = d.list.map((c) => c.dest.key)
    expect(keys).toContain('smart:2')
    expect(keys).not.toContain('smart:1')
    expect(keys).toContain('album:5')
    expect(keys).not.toContain('album:6')
  })

  it('offers the person template for the top 3 visible named people', () => {
    const people = [person(1, 'Ann', 5), person(2, 'Bob', 50), person(3, '', 99), person(4, 'Cy', 80, true), person(5, 'Di', 20), person(6, 'Ed', 1)]
    const d = buildCandidates(sources({ people }))
    const template = d.searches.filter((c) => c.dest.saved?.kind === 'builtin' && c.dest.saved.key === 'person_year').map((c) => c.dest.label)
    expect(template).toEqual(['Photos of Bob this year', 'Photos of Di this year', 'Photos of Ann this year'])
    expect(d.searches.every((c) => c.entry || c.icon === 'relative')).toBe(true)
    expect(d.list.filter((c) => c.dest.group === 'Person').map((c) => c.dest.label)).toEqual(['Ann', 'Bob', 'Di', 'Ed'])
  })

  it('expands places, tags (path segments + synonyms searchable) and trips', () => {
    const d = buildCandidates(
      sources({
        places: [
          {
            cc: 'IT',
            name: 'Italy',
            count: 9,
            regions: [
              { admin1: 'Lazio', count: 5, cities: [{ city: 'Rome', count: 5 }] },
              { admin1: null, count: 1, cities: [{ city: 'X', count: 1 }] }
            ]
          }
        ],
        tags: [tag(1, 'Travel|Café', ['coffee'])],
        events: { items: [event(1, 'Trip to Italy', 'trip'), event(2, 'Party', 'event')], total: 2 }
      })
    )
    const by = new Map(d.list.map((c) => [c.dest.key, c]))
    expect(by.get('place:IT:Lazio:Rome')?.dest).toMatchObject({ sub: 'Lazio, Italy', source: { kind: 'place', cc: 'IT', admin1: 'Lazio', city: 'Rome' } })
    expect(by.get('place:IT::X')?.dest.source).toEqual({ kind: 'place', cc: 'IT', city: 'X' })
    expect(by.get('tag:1')).toMatchObject({ nameF: 'cafe', segF: ['travel', 'coffee'], dest: { sub: 'Travel' } })
    expect(by.get('event:1')?.icon).toBe('trip')
    expect(by.get('event:2')?.icon).toBeUndefined()
  })

  it('drops removed roots', () => {
    expect(buildCandidates(sources({ roots: [root(1), root(2, { status: 'removed' })] })).roots.map((r) => r.id)).toEqual([1])
  })

  it('describes unbacked saved searches by what they restore', () => {
    expect(
      describeSaved(saved('a', 'n', null, { text: 'cat', rules: { field: 'rating', cmp: '>=', value: 3 }, source: { kind: 'album', id: 2 } }), false)
    ).toBe('Saved search · “cat” + filters + album')
    expect(describeSaved(saved('a', 'n', null), false)).toBe('Saved search')
  })
})

describe('buildItems', () => {
  const data: Loaded = buildCandidates(sources({ roots: [root(1), root(2)], saved: [saved('u', 'Mine', null)], albums: [album(5, 'Rome trip')] }))

  it('empty query: recents, library folders, then saved searches (with the save row)', () => {
    const recent = [
      dest('album:5'),
      dest('root:1', { group: 'Folder', source: { kind: 'root', id: 1 } }),
      dest('saved:u', { group: 'Search', saved: { kind: 'user', id: 'u' } })
    ]
    const items = buildItems(input({ data, recent, save: { sub: 'All Photos', source: { kind: 'builtin', key: 'all' } } }))
    expect(items.map((i) => [i.key, i.section])).toEqual([
      ['album:5', 'Recent'],
      ['root:1', undefined],
      ['root:2', 'Library folders'],
      ['save-search', 'Saved searches'],
      ...data.searches.map((c) => [c.dest.key, undefined])
    ])
    const noSave = buildItems(input({ data }))
    expect(noSave.find((i) => i.key === 'saved:u')?.section).toBe('Saved searches')
    expect(noSave[0].section).toBeUndefined()
  })

  it('ranks typed queries: year first, recents boosted, group order breaks ties', () => {
    const items = buildItems(input({ text: '2024', data }))
    expect(items[0]).toMatchObject({ key: 'year:2024-', group: 'Date', label: '2024' })
    const may = buildItems(input({ text: 'may 2024', data }))
    expect(may[0].label).toBe(monthLabel(2024, 5))

    const albumScore = scoreFolder(prepareQuery('rome'), foldKey('Rome trip'), []) ?? 0
    const rank = (folderScore: number, recent: Dest[] = []) =>
      buildItems(input({ text: 'rome', data, folders: { q: 'rome', hits: [hit(9, 'Rome', folderScore)] }, recent })).map((i) => i.key)
    expect(rank(albumScore + 60)).toEqual(['folder:9', 'album:5'])
    expect(rank(albumScore + 60, [dest('album:5')])).toEqual(['album:5', 'folder:9'])
    expect(rank(albumScore)).toEqual(['folder:9', 'album:5'])
    // Stale folder hits (for another query) are ignored.
    expect(buildItems(input({ text: 'rome', data, folders: { q: 'rom', hits: [hit(9, 'Rome', 9999)] } })).map((i) => i.key)).toEqual(['album:5'])
  })

  it('offers "Save current search…" for matching words only when saving is possible', () => {
    const save = { sub: 'x', source: { kind: 'builtin', key: 'all' } } as const
    expect(buildItems(input({ text: 'bookm', data, save })).some((i) => i.key === 'save-search')).toBe(true)
    expect(buildItems(input({ text: 'bookm', data })).some((i) => i.key === 'save-search')).toBe(false)
  })

  it('resolves pasted paths', () => {
    const p = '/Volumes/R1/a'
    const target = { ...hit(4, 'a', 0), crumbs: [] }
    expect(buildItems(input({ text: p, path: { q: p, r: { status: 'inside', target, exact: true, rest: '' } } }))[0]).toMatchObject({
      key: 'path:4',
      label: 'a',
      score: 3000
    })
    expect(buildItems(input({ text: p, path: { q: p, r: { status: 'inside', target, exact: false, rest: 'b' } } }))[0].label).toBe(
      'a (closest catalogued folder)'
    )
    expect(buildItems(input({ text: p, path: { q: p, r: { status: 'outside', path: p, exists: true, isDir: true } } }))[0]).toMatchObject({
      key: `add:${p}`,
      action: { kind: 'add', path: p },
      icon: 'add'
    })
    expect(buildItems(input({ text: p, path: { q: p, r: { status: 'outside', path: p, exists: false, isDir: false } } }))[0]).toMatchObject({
      label: 'No such folder',
      action: { kind: 'none' }
    })
    expect(buildItems(input({ text: p, path: { q: '/other', r: { status: 'invalid' } } }))).toEqual([])
  })
})

describe('recents', () => {
  it('hides saved-search recents until loaded, then only deleted ones', () => {
    const data = buildCandidates(sources({ saved: [saved('u', 'Mine', null)] }))
    const recent = [
      dest('a'),
      dest('saved:u', { saved: { kind: 'user', id: 'u' } }),
      dest('saved:gone', { saved: { kind: 'user', id: 'gone' } }),
      dest('builtin:picks_week', { saved: { kind: 'builtin', key: 'picks_week' } })
    ]
    expect(liveRecent(recent, data, false).map((d) => d.key)).toEqual(['a'])
    expect(liveRecent(recent, data, true).map((d) => d.key)).toEqual(['a', 'saved:u', 'builtin:picks_week'])
  })

  it('round-trips through storage, dropping malformed entries', () => {
    const list = withRecent([dest('a'), dest('b')], { ...dest('b'), sub: 'x' })
    expect(list.map((d) => d.key)).toEqual(['b', 'a'])
    expect(parseRecent(JSON.stringify([...list, { key: 1 }, null, { ...dest('c'), group: 'Nope' }]))).toEqual(list)
    expect(parseRecent('{')).toEqual([])
    expect(parseRecent(null)).toEqual([])
    expect(parseRecent('{"key":"a"}')).toEqual([])
  })

  it('keeps only serializable fields and caps the list', () => {
    let list: Dest[] = []
    for (let i = 0; i < 20; i++) {
      const item = { ...dest(`k${i}`), score: 1 }
      list = withRecent(list, item)
    }
    expect(list).toHaveLength(12)
    expect(list[0]).not.toHaveProperty('score')
  })
})
