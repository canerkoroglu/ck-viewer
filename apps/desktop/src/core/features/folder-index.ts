import { sep } from 'node:path'
import type { FolderRef, FolderTargetDTO } from '@shared/contract'
import { folderPreorder, type FolderEntry, type RootEntry, type TreeNode } from '@shared/folders'
import { core } from '../ctx'
import { joinRel, relInside } from '../../node/volumes'

/**
 * In-memory folder index for the Go-to bar and folder navigation: fuzzy ranking over 50k folders runs in a few ms
 * in JS, so no FTS table is needed. Rebuilt when a cheap signature (counts, ids, path lengths, roots) changes.
 */
export interface FolderIndex {
  sig: string
  roots: Map<number, IndexedRoot>
  folders: FolderEntry[]
  byId: Map<number, FolderEntry>
  /** `${rootId}\0${relPath}` (exact and lower-cased) → folder. */
  byPath: Map<string, FolderEntry>
  byPathLower: Map<string, FolderEntry>
  subtree: Map<number, number>
  order: TreeNode[]
  orderAt: Map<number, number>
}

export type IndexedRoot = RootEntry & { path: string }

interface IndexRootRow {
  id: number
  display_name: string
  current_path: string
}

interface IndexFolderRow {
  id: number
  root_id: number
  parent_id: number | null
  name: string
  rel_path: string
  photo_count: number
}

let folderIndex: FolderIndex | null = null

export function getFolderIndex(): FolderIndex {
  const sig =
    core.sql.val<string>(
      `SELECT (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(sum(photo_count), 0) || ':' || coalesce(sum(length(rel_path)), 0)
                 FROM folders WHERE status = 'present')
           || '|' || (SELECT coalesce(group_concat(id || ':' || status || ':' || display_name || ':' || current_path, '/'), '') FROM roots WHERE status <> 'removed') AS sig`
    ) ?? ''
  if (folderIndex?.sig === sig) return folderIndex
  const rootRows = core.sql.all<IndexRootRow>(`SELECT id, display_name, current_path FROM roots WHERE status <> 'removed'`)
  const roots = new Map(rootRows.map((r) => [r.id, { id: r.id, name: r.display_name, path: r.current_path }]))
  const rows = core.sql.all<IndexFolderRow>(`SELECT id, root_id, parent_id, name, rel_path, photo_count FROM folders WHERE status = 'present'`)
  const folders: FolderEntry[] = []
  const depth = new Map<number, number>()
  const byId = new Map<number, FolderEntry>()
  const byPath = new Map<string, FolderEntry>()
  const byPathLower = new Map<string, FolderEntry>()
  const subtree = new Map<number, number>()
  for (const r of rows) {
    if (!roots.has(r.root_id)) continue
    const f: FolderEntry = { id: r.id, rootId: r.root_id, parentId: r.parent_id, name: r.name, relPath: r.rel_path }
    folders.push(f)
    depth.set(f.id, f.relPath ? f.relPath.split('/').length : 0)
    byId.set(f.id, f)
    byPath.set(`${f.rootId}\0${f.relPath}`, f)
    byPathLower.set(`${f.rootId}\0${f.relPath.toLowerCase()}`, f)
    subtree.set(f.id, r.photo_count)
  }
  // Recursive counts: children before parents (deeper paths first).
  for (const f of [...folders].sort((a, b) => depth.get(b.id)! - depth.get(a.id)!)) {
    if (f.parentId === null || !byId.has(f.parentId)) continue
    subtree.set(f.parentId, (subtree.get(f.parentId) ?? 0) + (subtree.get(f.id) ?? 0))
  }
  const order = folderPreorder([...roots.values()], folders)
  const orderAt = new Map(order.map((n, i) => [n.folderId, i]))
  folderIndex = { sig, roots, folders, byId, byPath, byPathLower, subtree, order, orderAt }
  return folderIndex
}

export function targetOf(idx: FolderIndex, f: FolderEntry): FolderTargetDTO {
  const root = idx.roots.get(f.rootId)!
  const chain: FolderEntry[] = []
  for (let cur: FolderEntry | undefined = f; cur && cur.relPath !== ''; cur = cur.parentId === null ? undefined : idx.byId.get(cur.parentId)) chain.push(cur)
  chain.reverse()
  const rootSource = { kind: 'root' as const, id: root.id }
  const folderSource = (id: number) => ({ kind: 'folder' as const, id, recursive: true })
  return {
    source: f.relPath === '' ? rootSource : folderSource(f.id),
    label: f.relPath === '' ? root.name : f.name,
    rootId: root.id,
    folderId: f.id,
    ancestors: chain.slice(0, -1).map((c) => c.id),
    crumbs: [{ label: root.name, source: rootSource }, ...chain.map((c) => ({ label: c.name, source: folderSource(c.id) }))],
    path: f.relPath ? joinRel(root.path, f.relPath) : root.path,
    photoCount: idx.subtree.get(f.id) ?? 0
  }
}

export function folderOfRef(idx: FolderIndex, ref: FolderRef): FolderEntry | undefined {
  return ref.kind === 'folder' ? idx.byId.get(ref.id) : idx.byPath.get(`${ref.id}\0`)
}

function relIgnoringCase(base: string, p: string): string | null {
  const low = relInside(base.toLowerCase(), p.toLowerCase())
  // The rest keeps the spelling of `p`: as many trailing segments as the lower-cased match has.
  return low ? p.split(sep).filter(Boolean).slice(-low.split('/').length).join('/') : low
}

/** Root containing `p` (longest match; case-insensitive fallback for macOS file systems) and the relative rest. */
function rootFor(idx: FolderIndex, p: string): { root: IndexedRoot; rel: string } | null {
  let best: { root: IndexedRoot; rel: string } | null = null
  for (const root of idx.roots.values()) {
    const rel = relInside(root.path, p) ?? relIgnoringCase(root.path, p)
    if (rel !== null && (!best || root.path.length > best.root.path.length)) best = { root, rel }
  }
  return best
}

export interface CatalogFolderHit {
  idx: FolderIndex
  /** Deepest catalogued folder at or above the path. */
  folder: FolderEntry
  /** Whether `folder` is the path itself. */
  exact: boolean
  /** Path relative to its root. */
  rel: string
  /** Uncatalogued remainder below `folder` ('' when exact). */
  rest: string
}

/** Deepest catalogued folder at or above the absolute path `p` (exact, then case-insensitive per level). */
export function catalogFolderOf(p: string): CatalogFolderHit | null {
  const idx = getFolderIndex()
  const hit = rootFor(idx, p)
  if (!hit) return null
  const segs = hit.rel ? hit.rel.split('/') : []
  for (let n = segs.length; n >= 0; n--) {
    const rel = segs.slice(0, n).join('/')
    const f = idx.byPath.get(`${hit.root.id}\0${rel}`) ?? idx.byPathLower.get(`${hit.root.id}\0${rel.toLowerCase()}`)
    if (f) return { idx, folder: f, exact: n === segs.length, rel: hit.rel, rest: segs.slice(n).join('/') }
  }
  return null
}
