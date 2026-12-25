/**
 * Pure folder-tree helpers shared by Core (`library.searchFolders`, `library.folderNav`) and the renderer's
 * "Go to" bar: diacritics/case-insensitive folding, ranked fuzzy matching of names and path segments, and the
 * sidebar's depth-first folder order. No I/O here so it is unit-tested in Node (tests/goto-*.test.ts).
 */

/** Case- and diacritics-insensitive key ("Café Ñandú" → "cafe nandu"). */
export function foldKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
}

/** Match tiers: exact > prefix > word start > substring > path segment > fuzzy subsequence. */
export const TIER = { exact: 1000, prefix: 800, word: 650, substring: 500, segPrefix: 400, segSubstring: 300, fuzzy: 100, segFuzzy: 40 } as const

const SEP = /[\s\-_.()[\],&+]/

/** Fuzzy subsequence quality in [0, 1): consecutive runs and word starts score higher. null = not a subsequence. */
export function subsequence(q: string, t: string): number | null {
  if (!q) return 0
  let ti = 0
  let prev = -2
  let points = 0
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]
    let found = -1
    for (let k = ti; k < t.length; k++) {
      if (t[k] !== ch) continue
      if (found < 0) found = k
      if (k === prev + 1 || k === 0 || SEP.test(t[k - 1])) {
        found = k
        break
      }
    }
    if (found < 0) return null
    points += found === prev + 1 ? 3 : found === 0 || SEP.test(t[found - 1]) ? 2 : 0.5
    prev = found
    ti = found + 1
  }
  return Math.min(0.99, points / (q.length * 3 + Math.max(0, t.length - q.length) * 0.05))
}

/** Score one folded token against one folded name; null when it does not match at all. */
export function scoreName(token: string, name: string): number | null {
  if (!token) return 0
  if (name === token) return TIER.exact
  if (name.startsWith(token)) return TIER.prefix + Math.round((token.length / name.length) * 99)
  const at = name.indexOf(token)
  if (at > 0) return (SEP.test(name[at - 1]) ? TIER.word : TIER.substring) + Math.round((token.length / name.length) * 99)
  const f = subsequence(token, name)
  return f === null ? null : TIER.fuzzy + Math.round(f * 99)
}

function scoreSegments(token: string, segments: string[]): number | null {
  let best: number | null = null
  for (const s of segments) {
    let v: number | null = null
    if (s === token || s.startsWith(token)) v = TIER.segPrefix
    else if (s.includes(token)) v = TIER.segSubstring
    else if (token.length >= 3) {
      const f = subsequence(token, s)
      if (f !== null) v = TIER.segFuzzy + Math.round(f * 50)
    }
    if (v !== null && (best === null || v > best)) best = v
  }
  return best
}

export interface PreparedQuery {
  /** Folded tokens (split on spaces and slashes). */
  tokens: string[]
}

export function prepareQuery(text: string): PreparedQuery {
  return {
    tokens: foldKey(text)
      .split(/[\s/\\]+/)
      .filter(Boolean)
  }
}

/**
 * Rank a folder for a query. The last token is matched against the folder's own name (full tiers); earlier
 * tokens must match an ancestor path segment (or the name). Single-token queries also fall back to segments, so
 * "italy" finds "2024/Italy/…" children at a lower tier than the "Italy" folder itself.
 * `nameF` and `segmentsF` (ancestors incl. root name, top-down) must be folded with `foldKey`.
 */
export function scoreFolder(q: PreparedQuery, nameF: string, segmentsF: string[]): number | null {
  const { tokens } = q
  if (!tokens.length) return 0
  const last = tokens[tokens.length - 1]
  const own = scoreName(last, nameF)
  let total = 0
  if (tokens.length === 1) {
    if (own !== null) return own
    const seg = scoreSegments(last, segmentsF)
    return seg === null ? null : seg - 200 // inside a matching folder: below every own-name match tier
  }
  // Multi-token: each earlier token must match some ancestor segment (or the name), in any order.
  for (let i = 0; i < tokens.length - 1; i++) {
    const s = scoreSegments(tokens[i], segmentsF) ?? (scoreName(tokens[i], nameF) !== null ? TIER.segSubstring : null)
    if (s === null) return null
    total += s
  }
  if (own === null) return null
  return own + total / (tokens.length * 10)
}

/** Folder as held by Core's in-memory index (also the test input shape). */
export interface FolderEntry {
  id: number
  rootId: number
  parentId: number | null
  name: string
  /** Relative path within the root; '' for the root's own folder. */
  relPath: string
}

export interface RootEntry {
  id: number
  name: string
}

export interface RankedFolder {
  id: number
  score: number
}

/**
 * Rank folders (and roots, represented by their '' folder) for `text`. Recent picks (`boost`) get +120, which
 * lifts them within and one sub-tier above their match tier without beating a better tier. Ties: shallower first,
 * then name.
 */
export function rankFolders(
  folders: FolderEntry[],
  roots: Map<number, RootEntry>,
  text: string,
  limit: number,
  boost: ReadonlySet<number> = new Set()
): RankedFolder[] {
  const q = prepareQuery(text)
  if (!q.tokens.length) return []
  const out: { id: number; score: number; depth: number; name: string }[] = []
  for (const f of folders) {
    const root = roots.get(f.rootId)
    if (!root) continue
    const segs = f.relPath ? f.relPath.split('/') : []
    const name = f.relPath ? f.name : root.name
    const ancestors = [foldKey(root.name), ...segs.slice(0, -1).map(foldKey)]
    const s = scoreFolder(q, foldKey(name), f.relPath ? ancestors : [])
    if (s === null) continue
    out.push({ id: f.id, score: s + (boost.has(f.id) ? 120 : 0), depth: segs.length, name })
  }
  out.sort((a, b) => b.score - a.score || a.depth - b.depth || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return out.slice(0, limit).map(({ id, score }) => ({ id, score }))
}

/** SQLite `COLLATE NOCASE` ordering (ASCII-only case folding), to match the sidebar's `ORDER BY name COLLATE NOCASE`. */
export function nocaseCompare(a: string, b: string): number {
  const x = a.replace(/[A-Z]/g, (c) => c.toLowerCase())
  const y = b.replace(/[A-Z]/g, (c) => c.toLowerCase())
  return x < y ? -1 : x > y ? 1 : 0
}

/** A node of the sidebar folder tree in depth-first order: roots (their '' folder) and nested folders. */
export interface TreeNode {
  kind: 'root' | 'folder'
  rootId: number
  /** Folder id (the root's '' folder for root nodes). */
  folderId: number
  depth: number
}

/**
 * Depth-first (pre-order) sequence of the sidebar's Folders tree: roots by name (binary, like `listRoots`), then
 * each root's folders with siblings by name NOCASE (like `folderChildren`). Folders whose root folder is missing
 * are skipped (they are not reachable in the sidebar either).
 */
export function folderPreorder(roots: RootEntry[], folders: FolderEntry[]): TreeNode[] {
  const children = new Map<number, FolderEntry[]>()
  const rootFolder = new Map<number, FolderEntry>()
  for (const f of folders) {
    if (f.relPath === '') rootFolder.set(f.rootId, f)
    else if (f.parentId !== null) {
      const list = children.get(f.parentId)
      if (list) list.push(f)
      else children.set(f.parentId, [f])
    }
  }
  for (const list of children.values()) list.sort((a, b) => nocaseCompare(a.name, b.name) || a.id - b.id)
  const out: TreeNode[] = []
  const sortedRoots = [...roots].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id - b.id))
  for (const r of sortedRoots) {
    const rf = rootFolder.get(r.id)
    if (!rf) continue
    out.push({ kind: 'root', rootId: r.id, folderId: rf.id, depth: 0 })
    // Iterative DFS keeps deep trees off the call stack.
    const stack: { f: FolderEntry; depth: number }[] = (children.get(rf.id) ?? []).map((f) => ({ f, depth: 1 })).reverse()
    while (stack.length) {
      const { f, depth } = stack.pop()!
      out.push({ kind: 'folder', rootId: r.id, folderId: f.id, depth })
      const kids = children.get(f.id)
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push({ f: kids[i], depth: depth + 1 })
    }
  }
  return out
}

/** Neighbour in pre-order (dir ±1), or the parent node for 'parent'; -1 when there is none. */
export function adjacentNode(order: TreeNode[], at: number, dir: 'next' | 'prev' | 'parent'): number {
  if (dir === 'next') return at < 0 ? (order.length ? 0 : -1) : at + 1 < order.length ? at + 1 : -1
  if (dir === 'prev') return at < 0 ? order.length - 1 : at - 1
  if (at < 0) return -1
  const depth = order[at].depth
  for (let i = at - 1; i >= 0; i--) if (order[i].depth < depth) return i
  return -1
}

/** Expand `~`, strip `file://`, collapse duplicate and trailing slashes. Returns null for non-absolute input. */
export function normalizeUserPath(input: string, home: string): string | null {
  let p = input.trim().replace(/^["']|["']$/g, '')
  if (p.startsWith('file://')) {
    try {
      p = decodeURIComponent(p.slice(7))
    } catch {
      return null // malformed %-escape in a pasted file:// URL: not a usable path
    }
  }
  if (/^~([\\/]|$)/.test(p)) p = home.replace(/[\\/]+$/, '') + p.slice(1)
  const win = /^\/?([a-z]:)(?=[\\/]|$)|^\\\\(?=[^\\/])/i.exec(p)
  if (win) return windowsPath(p.slice(win[0].length), win[1])
  if (!p.startsWith('/')) return null
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return '/' + parts.join('/')
}

/** `rest` below a drive (`C:`) or, without one, a network share (`\\server\share`), with `.` and `..` resolved. */
function windowsPath(rest: string, drive: string | undefined): string {
  const parts: string[] = []
  for (const seg of rest.split(/[\\/]/)) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return `${drive ? drive.toUpperCase() : '\\'}\\${parts.join('\\')}`
}

/** True when the go-to text looks like a filesystem path rather than a search. */
export const looksLikePath = (text: string): boolean => /^\s*(["']?)(\/|~[\\/]|~$|file:\/\/|[a-z]:[\\/]|\\\\[^\\/])/i.test(text)
