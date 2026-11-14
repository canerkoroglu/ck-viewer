import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import { RpcError } from '@shared/rpc'
import type { FolderHitDTO, FolderRef, FolderTargetDTO, HandlerModule } from '@shared/contract'
import type { RootDTO, FolderDTO } from '@shared/types'
import { adjacentNode, folderPreorder, normalizeUserPath, rankFolders, type FolderEntry, type RootEntry, type TreeNode } from '@shared/folders'
import { idsOf } from '../query'
import { core } from '../ctx'
import { scanRoot } from '../scanner'
import { watchRoot, unwatchRoot } from '../watcher'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import { forgetTrash, initTrash, listTrash, photoAt, putBack, trashCount, trashThumb } from '../trash'

/**
 * In-memory folder index for the Go-to bar and folder navigation: fuzzy ranking over 50k folders runs in a few ms
 * in JS, so no FTS table is needed. Rebuilt when a cheap signature (counts, ids, path lengths, roots) changes.
 */
interface FolderIndex {
  sig: string
  roots: Map<number, RootEntry & { path: string }>
  folders: FolderEntry[]
  byId: Map<number, FolderEntry>
  /** `${rootId}\0${relPath}` (exact and lower-cased) → folder. */
  byPath: Map<string, FolderEntry>
  byPathLower: Map<string, FolderEntry>
  subtree: Map<number, number>
  order: TreeNode[]
  orderAt: Map<number, number>
}

let folderIndex: FolderIndex | null = null

function getFolderIndex(): FolderIndex {
  const { sig } = core.sql
    .q(
      `SELECT (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(sum(photo_count), 0) || ':' || coalesce(sum(length(rel_path)), 0)
                 FROM folders WHERE status = 'present')
           || '|' || (SELECT coalesce(group_concat(id || ':' || status || ':' || display_name || ':' || current_path, '/'), '') FROM roots WHERE status <> 'removed') AS sig`
    )
    .get() as { sig: string }
  if (folderIndex?.sig === sig) return folderIndex
  const rootRows = core.sql.q(`SELECT id, display_name, current_path FROM roots WHERE status <> 'removed'`).all() as {
    id: number
    display_name: string
    current_path: string
  }[]
  const roots = new Map(rootRows.map((r) => [r.id, { id: r.id, name: r.display_name, path: r.current_path }]))
  const rows = core.sql
    .q(`SELECT id, root_id, parent_id, name, rel_path, photo_count FROM folders WHERE status = 'present'`)
    .all() as { id: number; root_id: number; parent_id: number | null; name: string; rel_path: string; photo_count: number }[]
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

function targetOf(idx: FolderIndex, f: FolderEntry): FolderTargetDTO {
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
    path: f.relPath ? `${root.path}/${f.relPath}` : root.path,
    photoCount: idx.subtree.get(f.id) ?? 0
  }
}

function folderOfRef(idx: FolderIndex, ref: FolderRef): FolderEntry | undefined {
  return ref.kind === 'folder' ? idx.byId.get(ref.id) : idx.byPath.get(`${ref.id}\0`)
}

/** Root containing `p` (longest match; case-insensitive fallback for macOS file systems) and the relative rest. */
function rootFor(idx: FolderIndex, p: string): { root: RootEntry & { path: string }; rel: string } | null {
  let best: { root: RootEntry & { path: string }; rel: string } | null = null
  for (const root of idx.roots.values()) {
    const rp = root.path.replace(/\/+$/, '')
    const inside = p === rp || p.startsWith(rp + '/') || p.toLowerCase() === rp.toLowerCase() || p.toLowerCase().startsWith(rp.toLowerCase() + '/')
    if (inside && (!best || rp.length > best.root.path.length)) best = { root, rel: p.slice(rp.length + 1) }
  }
  return best
}

interface RootRow {
  id: number
  current_path: string
  display_name: string
  status: RootDTO['status']
  watch: number
  faces_enabled: number
  last_scan_at: number | null
  n: number
}

function rootDto(id: number): RootDTO {
  const r = core.sql
    .q(
      `SELECT r.*, (SELECT coalesce(sum(photo_count),0) FROM folders WHERE root_id = r.id) AS n FROM roots r WHERE r.id = ?`
    )
    .get(id) as RootRow | undefined
  if (!r) throw new RpcError('NOT_FOUND', 'root not found')
  return {
    id: r.id,
    path: r.current_path,
    name: r.display_name,
    status: r.status,
    watch: !!r.watch,
    facesEnabled: !!r.faces_enabled,
    photoCount: r.n,
    lastScanAt: r.last_scan_at
  }
}

async function resolveToken(token: string): Promise<string> {
  const path = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!path) throw new RpcError('PERMISSION', 'Folder access token expired; choose the folder again')
  const s = await stat(path).catch(() => null)
  if (!s?.isDirectory()) throw new RpcError('VALIDATION', 'Not a folder')
  return path
}

function startScan(rootId: number): void {
  void scanRoot(rootId).catch((err) => log.error('scan failed', err))
}

/** Deepest catalogued folder at or above `dir` (absolute) and whether it is `dir` itself. */
function catalogFolderOf(dir: string): { idx: FolderIndex; folder: FolderEntry; exact: boolean; rel: string } | null {
  const idx = getFolderIndex()
  const hit = rootFor(idx, dir.replace(/\/+$/, ''))
  if (!hit) return null
  const segs = hit.rel ? hit.rel.split('/') : []
  for (let n = segs.length; n >= 0; n--) {
    const rel = segs.slice(0, n).join('/')
    const f = idx.byPath.get(`${hit.root.id}\0${rel}`) ?? idx.byPathLower.get(`${hit.root.id}\0${rel.toLowerCase()}`)
    if (f) return { idx, folder: f, exact: n === segs.length, rel: hit.rel }
  }
  return null
}

export function init(): void {
  initTrash()
}

export const handlers: HandlerModule = {
  'core.status': () => ({
    ready: true,
    photoCount: (core.sql.q('SELECT count(*) AS n FROM photos').get() as { n: number }).n,
    offline: setting('privacy.offline'),
    facesEnabled: setting('faces.enabled'),
    firstRun: !setting('app.firstRunDone')
  }),

  async 'library.addRoot'({ pathToken }) {
    const path = await resolveToken(pathToken)
    const overlap = core.sql
      .q(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)
      .all() as { id: number; current_path: string }[]
    for (const o of overlap) {
      if (o.current_path === path) return rootDto(o.id)
      if (path.startsWith(o.current_path + '/')) throw new RpcError('CONFLICT', `Already inside library folder ${o.current_path}`)
    }
    const id = Number(
      core.sql
        .q(`INSERT INTO roots(current_path, display_name, status, created_at) VALUES (?,?, 'online', ?)`)
        .run(path, basename(path) || path, Date.now()).lastInsertRowid
    )
    // Nested roots added earlier get merged into the new parent root on its scan: remove them (their photos are re-linked by move detection).
    for (const o of overlap) if (o.current_path.startsWith(path + '/')) core.sql.q(`UPDATE roots SET status = 'removed' WHERE id = ?`).run(o.id)
    core.emit('library.changed', {})
    startScan(id)
    void watchRoot(id, path)
    return rootDto(id)
  },

  async 'library.removeRoot'({ id }) {
    await unwatchRoot(id)
    const ids = (core.sql
      .q(`SELECT f.photo_id AS id FROM files f JOIN folders d ON d.id = f.folder_id WHERE d.root_id = ? AND f.role = 'primary' AND f.photo_id IS NOT NULL`)
      .all(id) as { id: number }[]).map((r) => r.id)
    core.sql.tx(() => {
      for (const c of chunks(ids)) core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
      core.sql.q('DELETE FROM roots WHERE id = ?').run(id)
    })
    for (const c of chunks(ids)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
    await core.hooks.emit('photos.removed', { ids })
    core.emit('library.changed', {})
    core.emit('query.invalidated', { reason: 'root removed' })
  },

  async 'library.relocateRoot'({ id, pathToken }) {
    const path = await resolveToken(pathToken)
    core.sql.q(`UPDATE roots SET current_path = ?, status = 'online' WHERE id = ?`).run(path, id)
    startScan(id)
    void watchRoot(id, path)
    core.emit('library.changed', {})
    return rootDto(id)
  },

  'library.listRoots': () =>
    (core.sql.q(`SELECT id FROM roots WHERE status <> 'removed' ORDER BY display_name`).all() as { id: number }[]).map((r) => rootDto(r.id)),

  'library.folderChildren'({ rootId, parentId }) {
    const rows = core.sql
      .q(
        `SELECT f.id, f.root_id, f.parent_id, f.name, f.rel_path,
           (SELECT coalesce(sum(c.photo_count), 0) FROM folders c WHERE c.root_id = f.root_id
              AND (c.id = f.id OR (c.rel_path >= f.rel_path || '/' AND c.rel_path < f.rel_path || '0'))) AS total,
           EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = f.id AND c.status = 'present') AS has_children
         FROM folders f WHERE f.root_id = ? AND f.status = 'present' AND ${parentId === null ? `f.rel_path <> '' AND f.parent_id = (SELECT id FROM folders WHERE root_id = ? AND rel_path = '')` : 'f.parent_id = ?'}
         ORDER BY f.name COLLATE NOCASE`
      )
      .all(rootId, parentId === null ? rootId : parentId) as {
      id: number
      root_id: number
      parent_id: number | null
      name: string
      rel_path: string
      total: number
      has_children: number
    }[]
    return rows.map(
      (r): FolderDTO => ({
        id: r.id,
        rootId: r.root_id,
        parentId: r.parent_id,
        name: r.name,
        relPath: r.rel_path,
        photoCount: r.total,
        hasChildren: !!r.has_children
      })
    )
  },

  async 'library.rescan'({ rootId }) {
    const ids = rootId
      ? [rootId]
      : (core.sql.q(`SELECT id FROM roots WHERE status <> 'removed'`).all() as { id: number }[]).map((r) => r.id)
    for (const id of ids) startScan(id)
  },

  'library.setRootOptions'({ id, watch, facesEnabled }) {
    if (watch !== undefined) {
      core.sql.q('UPDATE roots SET watch = ? WHERE id = ?').run(watch ? 1 : 0, id)
      const r = rootDto(id)
      if (watch) void watchRoot(id, r.path)
      else void unwatchRoot(id)
    }
    if (facesEnabled !== undefined) core.sql.q('UPDATE roots SET faces_enabled = ? WHERE id = ?').run(facesEnabled ? 1 : 0, id)
    core.emit('library.changed', {})
    return rootDto(id)
  },

  'library.counts'() {
    const one = (sql: string) => (core.sql.q(sql).get() as { n: number }).n
    return {
      all: one('SELECT count(*) AS n FROM photos WHERE hidden = 0'),
      favorites: one('SELECT count(*) AS n FROM photos WHERE favorite = 1 AND hidden = 0'),
      hidden: one('SELECT count(*) AS n FROM photos WHERE hidden = 1'),
      picks: one(`SELECT count(*) AS n FROM photos WHERE flag = 'pick' AND hidden = 0`),
      rejected: one(`SELECT count(*) AS n FROM photos WHERE flag = 'reject' AND hidden = 0`),
      unrated: one(`SELECT count(*) AS n FROM photos WHERE rating = 0 AND coalesce(flag, '') <> 'reject' AND hidden = 0`),
      videos: one(`SELECT count(*) AS n FROM photos WHERE media_type = 'video' AND hidden = 0`),
      raw: one(`SELECT count(*) AS n FROM photos WHERE media_type = 'raw' AND hidden = 0`),
      missing: one(`SELECT count(DISTINCT photo_id) AS n FROM files WHERE role = 'primary' AND status = 'missing'`),
      has_gps: one('SELECT count(*) AS n FROM photos WHERE has_gps = 1 AND hidden = 0'),
      recent_imported: one(`SELECT count(*) AS n FROM photos WHERE imported_at >= ${Date.now() - 30 * 86400000} AND hidden = 0`),
      recent_viewed: one('SELECT count(*) AS n FROM photos WHERE last_viewed_at IS NOT NULL AND hidden = 0')
    }
  },

  async 'library.purgeMissing'({ ids }) {
    const target = ids?.length
      ? ids
      : (core.sql.q(`SELECT DISTINCT photo_id AS id FROM files WHERE role = 'primary' AND status = 'missing' AND photo_id IS NOT NULL`).all() as {
          id: number
        }[]).map((r) => r.id)
    let removed = 0
    core.sql.tx(() => {
      for (const c of chunks(target)) {
        removed += core.sql.db
          .prepare(
            `DELETE FROM photos WHERE id IN (${qs(c.length)}) AND EXISTS (SELECT 1 FROM files f WHERE f.photo_id = photos.id AND f.role = 'primary' AND f.status = 'missing')`
          )
          .run(...c).changes
      }
    })
    await core.hooks.emit('photos.removed', { ids: target })
    core.emit('query.invalidated', { reason: 'purge' })
    core.emit('library.changed', {})
    return { removed }
  },

  'library.searchFolders'({ text, limit, boost }) {
    const idx = getFolderIndex()
    return rankFolders(idx.folders, idx.roots, text, limit, new Set(boost ?? [])).map(({ id, score }): FolderHitDTO => {
      const f = idx.byId.get(id)!
      return { ...targetOf(idx, f), relPath: f.relPath, rootName: idx.roots.get(f.rootId)!.name, score }
    })
  },

  async 'library.resolvePath'({ path }) {
    const p = normalizeUserPath(path, homedir())
    if (!p) return { status: 'invalid' }
    const idx = getFolderIndex()
    const hit = rootFor(idx, p)
    if (hit) {
      const segs = hit.rel ? hit.rel.split('/') : []
      for (let n = segs.length; n >= 0; n--) {
        const rel = segs.slice(0, n).join('/')
        const f = idx.byPath.get(`${hit.root.id}\0${rel}`) ?? idx.byPathLower.get(`${hit.root.id}\0${rel.toLowerCase()}`)
        if (f) return { status: 'inside', target: targetOf(idx, f), exact: n === segs.length, rest: segs.slice(n).join('/') }
      }
    }
    const s = await stat(p).catch(() => null)
    return { status: 'outside', path: p, exists: !!s, isDir: !!s?.isDirectory() }
  },

  'library.folderNav'({ from, dir }) {
    const idx = getFolderIndex()
    const f = from ? folderOfRef(idx, from) : undefined
    const at = f ? (idx.orderAt.get(f.id) ?? -1) : -1
    if (from && at < 0) return null
    const next = adjacentNode(idx.order, at, dir)
    return next < 0 ? null : targetOf(idx, idx.byId.get(idx.order[next].folderId)!)
  },

  'library.folderTarget'({ ref }) {
    const idx = getFolderIndex()
    const f = folderOfRef(idx, ref)
    return f ? targetOf(idx, f) : null
  },

  'library.queryAspects'({ queryId }) {
    const ids = idsOf(queryId)
    const aspect = new Map<number, number>()
    for (const c of chunks(ids, 20000)) {
      const rows = core.sql
        .q(`SELECT id, width, height FROM photos WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(c)) as { id: number; width: number | null; height: number | null }[]
      for (const r of rows) if (r.width && r.height) aspect.set(r.id, Math.round((r.width / r.height) * 1000))
    }
    return ids.map((id) => aspect.get(id) ?? 0)
  },

  'library.queryPositions'({ queryId, ids }) {
    const want = new Set(ids)
    const all = idsOf(queryId)
    const positions: number[] = []
    const found: number[] = []
    for (let i = 0; i < all.length && positions.length < want.size; i++)
      if (want.has(all[i])) {
        positions.push(i)
        found.push(all[i])
      }
    return { positions, ids: found }
  },

  // Recently Deleted ------------------------------------------------------------------------------
  'trash.list': ({ limit }) => listTrash(limit),
  'trash.count': () => trashCount(),
  'trash.thumb': ({ id }) => trashThumb(id),
  'trash.putBack': ({ id, onConflict }) => putBack(id, onConflict),
  'trash.forget': ({ ids }) => forgetTrash(ids),

  async 'library.locatePath'({ path }) {
    const p = normalizeUserPath(path, homedir())
    if (!p) return { status: 'outside', isDir: false, exists: false }
    const s = await stat(p).catch(() => null)
    const isDir = !!s?.isDirectory()
    const dir = isDir ? p : dirname(p)
    let at = catalogFolderOf(dir)
    if (!at) return { status: 'outside', isDir, exists: !!s }
    const fileIn = (a: NonNullable<typeof at>) => (!isDir && a.exact ? photoAt(a.folder.rootId, a.folder.relPath, basename(p)) : null)
    let photoId = fileIn(at)
    // Inside a library folder but not catalogued yet (watching off, brand-new file or folder): scan just that folder.
    if (s && (!at.exact || (!isDir && photoId === null))) {
      await scanRoot(at.folder.rootId, { folders: [at.rel] }).catch((err) => log.warn('open-file scan failed', String(err)))
      at = catalogFolderOf(dir) ?? at
      photoId = fileIn(at)
    }
    return { status: 'inside', target: targetOf(at.idx, at.folder), photoId }
  }
}
