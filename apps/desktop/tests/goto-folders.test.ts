import { describe, expect, it } from 'vitest'
import {
  adjacentNode,
  folderPreorder,
  foldKey,
  looksLikePath,
  normalizeUserPath,
  rankFolders,
  scoreFolder,
  prepareQuery,
  TIER,
  type FolderEntry,
  type RootEntry
} from '@shared/folders'

const roots = new Map<number, RootEntry>([
  [1, { id: 1, name: 'Photos' }],
  [2, { id: 2, name: 'Archive' }]
])

let nextId = 100
const f = (rootId: number, relPath: string, parentId: number | null, id = nextId++): FolderEntry => ({
  id,
  rootId,
  parentId,
  relPath,
  name: relPath ? relPath.split('/').pop()! : ''
})

// Photos/
//   2024/ (Italy/{Rome, Florence}, Japan/Kyoto)
//   2025/
//   Italy trip/
//   italy/            (case variant, sorted with NOCASE)
//   Ålesund/
// Archive/
//   Scans/
const P = f(1, '', null, 1)
const y24 = f(1, '2024', P.id, 10)
const it24 = f(1, '2024/Italy', y24.id, 11)
const rome = f(1, '2024/Italy/Rome', it24.id, 12)
const flo = f(1, '2024/Italy/Florence', it24.id, 13)
const jp = f(1, '2024/Japan', y24.id, 14)
const kyoto = f(1, '2024/Japan/Kyoto', jp.id, 15)
const y25 = f(1, '2025', P.id, 16)
const trip = f(1, 'Italy trip', P.id, 17)
const italyLower = f(1, 'italy', P.id, 18)
const ales = f(1, 'Ålesund', P.id, 19)
const A = f(2, '', null, 2)
const scans = f(2, 'Scans', A.id, 20)
const folders = [P, y24, it24, rome, flo, jp, kyoto, y25, trip, italyLower, ales, A, scans]

describe('folding', () => {
  it('is case and diacritics insensitive', () => {
    expect(foldKey('Ålesund')).toBe('alesund')
    expect(foldKey('Café NAÏVE')).toBe('cafe naive')
  })
})

describe('fuzzy folder ranking', () => {
  it('orders exact > prefix > word / substring > fuzzy', () => {
    const q = prepareQuery('italy')
    const exact = scoreFolder(q, 'italy', [])!
    const prefix = scoreFolder(q, 'italy trip', [])!
    const word = scoreFolder(q, 'summer italy', [])!
    const sub = scoreFolder(q, 'myitaly', [])!
    const fuzzy = scoreFolder(q, 'i-t-a-l-y', [])!
    expect(exact).toBe(TIER.exact)
    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(word)
    expect(word).toBeGreaterThan(sub)
    expect(sub).toBeGreaterThan(fuzzy)
    expect(scoreFolder(q, 'japan', [])).toBeNull()
  })

  it('ranks exact names first, then prefixes, then folders inside matching paths', () => {
    const ranked = rankFolders(folders, roots, 'italy', 20).map((r) => r.id)
    // Exact matches (shallower first): Photos/italy, Photos/2024/Italy.
    expect(ranked.slice(0, 2)).toEqual([italyLower.id, it24.id])
    expect(ranked[2]).toBe(trip.id)
    // Children of an "Italy" folder match through their path segments, below every name match.
    expect(ranked).toContain(rome.id)
    expect(ranked.indexOf(rome.id)).toBeGreaterThan(ranked.indexOf(trip.id))
    expect(ranked).not.toContain(kyoto.id)
  })

  it('matches path segments for multi-token and slash queries', () => {
    expect(rankFolders(folders, roots, '2024/italy', 5)[0].id).toBe(it24.id)
    expect(rankFolders(folders, roots, '2024 rome', 5)[0].id).toBe(rome.id)
    expect(rankFolders(folders, roots, 'japan kyo', 5)[0].id).toBe(kyoto.id)
    expect(rankFolders(folders, roots, '2025 rome', 5)).toEqual([])
  })

  it('finds roots by name and is diacritics-insensitive', () => {
    expect(rankFolders(folders, roots, 'archive', 3)[0].id).toBe(A.id)
    expect(rankFolders(folders, roots, 'alesund', 3)[0].id).toBe(ales.id)
  })

  it('fuzzy subsequences still match', () => {
    expect(rankFolders(folders, roots, 'flrnc', 3)[0].id).toBe(flo.id)
  })

  it('boosts recent picks within a tier', () => {
    const plain = rankFolders(folders, roots, 'italy', 3).map((r) => r.id)
    const boosted = rankFolders(folders, roots, 'italy', 3, new Set([it24.id])).map((r) => r.id)
    expect(plain[0]).toBe(italyLower.id)
    expect(boosted[0]).toBe(it24.id)
  })

  it('returns nothing for an empty query', () => {
    expect(rankFolders(folders, roots, '   ', 10)).toEqual([])
  })
})

describe('folder tree order', () => {
  const order = folderPreorder([...roots.values()], folders)
  const ids = order.map((n) => n.folderId)

  it('is depth-first with roots by name and siblings by name (NOCASE)', () => {
    expect(ids).toEqual([A.id, scans.id, P.id, y24.id, it24.id, flo.id, rome.id, jp.id, kyoto.id, y25.id, italyLower.id, trip.id, ales.id])
    expect(order[0]).toMatchObject({ kind: 'root', depth: 0 })
    expect(order[ids.indexOf(rome.id)].depth).toBe(3)
  })

  it('next / previous walk the order across roots and stop at the ends', () => {
    const at = (id: number) => ids.indexOf(id)
    expect(ids[adjacentNode(order, at(scans.id), 'next')]).toBe(P.id)
    expect(ids[adjacentNode(order, at(rome.id), 'next')]).toBe(jp.id)
    expect(ids[adjacentNode(order, at(jp.id), 'prev')]).toBe(rome.id)
    expect(adjacentNode(order, at(ales.id), 'next')).toBe(-1)
    expect(adjacentNode(order, at(A.id), 'prev')).toBe(-1)
    expect(adjacentNode(order, -1, 'next')).toBe(0)
  })

  it('parent goes up one level (to the root node at the top)', () => {
    const at = (id: number) => ids.indexOf(id)
    expect(ids[adjacentNode(order, at(rome.id), 'parent')]).toBe(it24.id)
    expect(ids[adjacentNode(order, at(y24.id), 'parent')]).toBe(P.id)
    expect(adjacentNode(order, at(P.id), 'parent')).toBe(-1)
  })
})

describe('typed paths', () => {
  it('normalises ~, file:// URLs, quotes, dot segments and trailing slashes', () => {
    expect(normalizeUserPath('~/Pictures/2024/', '/Users/me')).toBe('/Users/me/Pictures/2024')
    expect(normalizeUserPath('"/Volumes/Photos//2024/./Italy/"', '/Users/me')).toBe('/Volumes/Photos/2024/Italy')
    expect(normalizeUserPath('file:///Volumes/My%20Photos/a/../b', '/Users/me')).toBe('/Volumes/My Photos/b')
    expect(normalizeUserPath('Pictures/2024', '/Users/me')).toBeNull()
    // Windows: drives (either slash, any case), the home folder, file:// URLs and network shares.
    expect(normalizeUserPath('"c:\\Users\\me\\\\Pictures\\.\\2024\\"', 'C:\\Users\\me')).toBe('C:\\Users\\me\\Pictures\\2024')
    expect(normalizeUserPath('D:/Photos/a/../b', 'C:\\Users\\me')).toBe('D:\\Photos\\b')
    expect(normalizeUserPath('d:\\', 'C:\\Users\\me')).toBe('D:\\')
    expect(normalizeUserPath('~\\Pictures', 'C:\\Users\\me')).toBe('C:\\Users\\me\\Pictures')
    expect(normalizeUserPath('file:///D:/My%20Photos', 'C:\\Users\\me')).toBe('D:\\My Photos')
    expect(normalizeUserPath('\\\\nas\\photos\\2024', 'C:\\Users\\me')).toBe('\\\\nas\\photos\\2024')
  })
  it('detects path-like input', () => {
    expect(looksLikePath('/Volumes/Photos')).toBe(true)
    expect(looksLikePath('~/Pictures')).toBe(true)
    for (const p of ['C:\\Photos', 'd:/x', '~\\Pictures', '\\\\nas\\photos']) expect(looksLikePath(p)).toBe(true)
    expect(looksLikePath('italy 2024')).toBe(false)
  })
})
