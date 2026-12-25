import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { RECENT_VIEWED_MAX } from '@shared/query'
import type { FolderHitDTO, HandlerModule } from '@shared/contract'
import type { RootDTO, FolderDTO } from '@shared/types'
import { adjacentNode, normalizeUserPath, rankFolders } from '@shared/folders'
import { idsOf, resolveSelection, yearCounts } from '../query'
import { core } from '../ctx'
import { scanRoot, scanSettled } from '../scanner'
import { holdRoots, startWatchers, stopWatchers, watchRoot, unwatchRoot } from '../watcher'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { log } from '../../node/log'
import { isInside, relInside } from '../../node/volumes'
import { insideLibraryBundle, libraryBundleOf } from '../protected'
import { currentFilter } from '../scan/patterns'
import { forgetTrash, initTrash, listTrash, photoAt, putBack, trashCount, trashThumb } from '../trash'
import { mergeNestedRoot, repairRemovedRoots } from '../scan/merge'
import { confirmLocate, locateFile, missingAmong } from '../scan/relink'
import { catalogFolderOf, folderOfRef, getFolderIndex, targetOf } from './folder-index'
import { recordRootVolumeLater, relocateRootTo } from '../roots'

interface RootRow {
  id: number
  current_path: string
  display_name: string
  status: RootDTO['status']
  watch: number
  faces_enabled: number
  read_only: number
  last_scan_at: number | null
  n: number
}

interface FolderChildRow {
  id: number
  root_id: number
  parent_id: number | null
  name: string
  rel_path: string
  total: number
  has_children: number
}

interface AspectRow {
  id: number
  width: number | null
  height: number | null
}

function rootDto(id: number): RootDTO {
  const r = core.sql.get<RootRow>(`SELECT r.*, (SELECT coalesce(sum(photo_count),0) FROM folders WHERE root_id = r.id) AS n FROM roots r WHERE r.id = ?`, id)
  if (!r) throw new RpcError('NOT_FOUND', t('core.library.rootNotFound'))
  return {
    id: r.id,
    path: r.current_path,
    name: r.display_name,
    status: r.status,
    watch: !!r.watch,
    facesEnabled: !!r.faces_enabled,
    photoCount: r.n,
    lastScanAt: r.last_scan_at,
    readOnly: !!r.read_only
  }
}

/** Redeem a path token from main; throws unless it names an existing folder (or file with `kind: 'file'`). */
async function resolveToken(token: string, kind: 'folder' | 'file' = 'folder'): Promise<string> {
  const path = await core.main.call<string | null>('main.resolvePathToken', { token })
  if (!path) throw new RpcError('PERMISSION', t(kind === 'file' ? 'core.library.fileTokenExpired' : 'core.library.folderTokenExpired'))
  // Vanished/unreadable path: reported as "Not a folder/file" below.
  const s = await stat(path).catch(() => null)
  if (kind === 'folder' ? !s?.isDirectory() : !s?.isFile())
    throw new RpcError('VALIDATION', t(kind === 'file' ? 'core.library.notAFile' : 'core.library.notAFolder'))
  return path
}

function startScan(rootId: number): void {
  void scanRoot(rootId).catch((err) => log.error('scan failed', err))
}

export function init(): void {
  initTrash()
  // Catalogs from versions that marked nested roots 'removed' (and let the parent register duplicates) are merged.
  const dropped = repairRemovedRoots()
  // Deferred so every feature module has registered its hooks.
  if (dropped.length) setTimeout(() => void core.hooks.emit('photos.removed', { ids: dropped }), 0)
  core.hooks.on('settings.changed', async ({ key }) => {
    if (key !== 'library.exclude' && key !== 'library.include') return
    // New patterns: re-subscribe watchers (native ignore list) and rescan every root. Newly excluded folders are
    // swept like deleted ones (their photos go to Missing Files, data kept until removed from the catalog).
    await stopWatchers()
    await startWatchers()
    for (const id of core.sql.col<number>(`SELECT id FROM roots WHERE status = 'online'`)) startScan(id)
  })
}

/** CONFLICT unless `path` is disjoint from every other library folder (not equal, inside or containing). */
function assertNoOverlap(path: string, exceptId: number): void {
  for (const o of core.sql.all<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE status <> 'removed' AND id <> ?`, exceptId)) {
    if (relInside(o.current_path, path) === '') throw new RpcError('CONFLICT', t('core.library.alreadyRoot', { path }))
    if (isInside(o.current_path, path)) throw new RpcError('CONFLICT', t('core.library.insideRoot', { path: o.current_path }))
    if (isInside(path, o.current_path)) throw new RpcError('CONFLICT', t('core.library.containsRoot', { path: o.current_path }))
  }
}

/**
 * Add `path` as a library folder (or return the one already there) and start its scan and watcher. A folder inside a
 * Photos/iPhoto/Aperture library bundle is read-only (no sidecars, renames, moves or trash: core/protected.ts).
 * `nestedBundle` (Apple Photos import): such a folder may sit inside another library folder when that one's scan
 * patterns skip it (`*.photoslibrary` by default); it stays a separate read-only root and is never merged.
 */
export async function addRootAt(path: string, opts: { nestedBundle?: boolean } = {}): Promise<number> {
  const bundle = insideLibraryBundle(path)
  const overlap = core.sql.all<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)
  for (const o of overlap) {
    const rel = relInside(o.current_path, path)
    if (rel === '') {
      if (bundle) core.sql.q(`UPDATE roots SET read_only = 1, write_policy = 'catalog' WHERE id = ?`).run(o.id)
      return o.id
    }
    if (rel !== null && !(opts.nestedBundle && bundle && skippedBy(rel))) throw new RpcError('CONFLICT', t('core.library.insideRoot', { path: o.current_path }))
  }
  const id = Number(
    core.sql
      .q(`INSERT INTO roots(current_path, display_name, status, read_only, write_policy, created_at) VALUES (?,?, 'online', ?, ?, ?)`)
      .run(path, displayNameOf(path), bundle ? 1 : 0, bundle ? 'catalog' : null, Date.now()).lastInsertRowid
  )
  // Library folders inside the new one are merged into it: their folders and files move over (photo ids,
  // ratings, tags, faces, albums kept), then the new root's first scan picks up the rest. Until its scan and
  // subscription are under way, the root check leaves the new root and the merged ones alone. Read-only roots inside
  // a library bundle that the new folder's patterns skip stay separate (merging would sweep them as excluded).
  const nested = overlap.flatMap((o) => {
    const rel = relInside(path, o.current_path)
    return rel === null || (insideLibraryBundle(o.current_path) && skippedBy(rel)) ? [] : [{ id: o.id, rel }]
  })
  const release = holdRoots([id, ...nested.map((o) => o.id)])
  try {
    const merged: number[] = []
    for (const o of nested) {
      await unwatchRoot(o.id)
      await scanSettled(o.id)
      merged.push(...mergeNestedRoot(o.id, id, o.rel))
    }
    if (merged.length) await core.hooks.emit('photos.removed', { ids: merged })
    core.emit('library.changed', {})
    startScan(id)
    void watchRoot(id, path)
  } finally {
    release()
  }
  // Disk identity + catalog-relative path, so the folder is found again on another mount point / Mac.
  recordRootVolumeLater(id, path)
  return id
}

/** Whether the scan patterns skip the folder at `rel` (relative to an enclosing library folder) or one of its parents. */
export function skippedBy(rel: string): boolean {
  const filter = currentFilter()
  const segs = rel.split('/').filter(Boolean)
  return segs.some((_, i) => !filter.walkDir(segs.slice(0, i + 1).join('/')))
}

/** `…/Photos Library.photoslibrary/originals` shows as "Photos Library (originals)". */
function displayNameOf(path: string): string {
  const bundle = libraryBundleOf(path)
  if (bundle && bundle !== path) return `${basename(bundle).replace(/\.[^.]+$/, '')} (${basename(path)})`
  return basename(path) || path
}

export const handlers: HandlerModule = {
  'core.status': () => ({
    ready: true,
    photoCount: core.sql.val('SELECT count(*) AS n FROM photos') ?? 0,
    offline: setting('privacy.offline'),
    facesEnabled: setting('faces.enabled'),
    firstRun: !setting('app.firstRunDone')
  }),

  async 'library.addRoot'({ pathToken }) {
    return rootDto(await addRootAt(await resolveToken(pathToken)))
  },

  async 'library.removeRoot'({ id }) {
    const release = holdRoots([id])
    try {
      await unwatchRoot(id)
      const ids = core.sql.col(
        `SELECT f.photo_id AS id FROM files f JOIN folders d ON d.id = f.folder_id WHERE d.root_id = ? AND f.role = 'primary' AND f.photo_id IS NOT NULL`,
        id
      )
      core.sql.tx(() => {
        for (const c of chunks(ids)) core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
        core.sql.q('DELETE FROM roots WHERE id = ?').run(id)
      })
      for (const c of chunks(ids)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
      await core.hooks.emit('photos.removed', { ids })
    } finally {
      release()
    }
    core.emit('library.changed', {})
    core.emit('query.invalidated', { reason: 'root removed' })
  },

  async 'library.relocateRoot'({ id, pathToken }) {
    const path = await resolveToken(pathToken)
    rootDto(id) // NOT_FOUND for unknown roots
    assertNoOverlap(path, id)
    await relocateRootTo(id, path)
    return rootDto(id)
  },

  'library.listRoots': () => core.sql.col(`SELECT id FROM roots WHERE status <> 'removed' ORDER BY display_name`).map((id) => rootDto(id)),

  'library.folderChildren'({ rootId, parentId }) {
    const rows = core.sql.all<FolderChildRow>(
      `SELECT f.id, f.root_id, f.parent_id, f.name, f.rel_path,
         (SELECT coalesce(sum(c.photo_count), 0) FROM folders c WHERE c.root_id = f.root_id
            AND (c.id = f.id OR (c.rel_path >= f.rel_path || '/' AND c.rel_path < f.rel_path || '0'))) AS total,
         EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = f.id AND c.status = 'present') AS has_children
       FROM folders f WHERE f.root_id = ? AND f.status = 'present' AND ${parentId === null ? `f.rel_path <> '' AND f.parent_id = (SELECT id FROM folders WHERE root_id = ? AND rel_path = '')` : 'f.parent_id = ?'}
       ORDER BY f.name COLLATE NOCASE`,
      rootId,
      parentId === null ? rootId : parentId
    )
    return rows.map((r): FolderDTO => ({
      id: r.id,
      rootId: r.root_id,
      parentId: r.parent_id,
      name: r.name,
      relPath: r.rel_path,
      photoCount: r.total,
      hasChildren: !!r.has_children
    }))
  },

  async 'library.rescan'({ rootId }) {
    const ids = rootId ? [rootId] : core.sql.col(`SELECT id FROM roots WHERE status <> 'removed'`)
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
    const one = (sql: string, ...params: unknown[]) => core.sql.val(sql, ...params) ?? 0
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
      no_gps: one('SELECT count(*) AS n FROM photos WHERE has_gps = 0 AND hidden = 0'),
      unidentified_faces: one(
        `SELECT count(DISTINCT fa.photo_id) AS n FROM faces fa JOIN photos p ON p.id = fa.photo_id
          WHERE fa.person_id IS NULL AND fa.assignment IN ('none','suggested') AND p.hidden = 0`
      ),
      recent_imported: one('SELECT count(*) AS n FROM photos WHERE imported_at >= ? AND hidden = 0', Date.now() - 30 * 86400000),
      recent_viewed: one(
        'SELECT count(*) AS n FROM (SELECT hidden FROM photos WHERE last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC, id DESC LIMIT ?) WHERE hidden = 0',
        RECENT_VIEWED_MAX
      )
    }
  },

  'library.years': () => yearCounts(),

  'library.cameras': () =>
    core.sql.all<{ camera: string; make: string | null; model: string | null; count: number }>(
      `SELECT trim(coalesce(m.camera_make, '') || ' ' || coalesce(m.camera_model, '')) AS camera, m.camera_make AS make, m.camera_model AS model,
         count(*) AS count
       FROM photo_metadata m JOIN photos p ON p.id = m.photo_id
       WHERE p.hidden = 0 GROUP BY camera HAVING camera <> '' ORDER BY count DESC, camera LIMIT 500`
    ),

  async 'library.purgeMissing'({ ids }) {
    const target = ids?.length
      ? ids
      : core.sql.col(`SELECT DISTINCT photo_id AS id FROM files WHERE role = 'primary' AND status = 'missing' AND photo_id IS NOT NULL`)
    const removed: number[] = []
    core.sql.tx(() => {
      for (const c of chunks(target)) {
        const gone = core.sql.db
          .prepare<unknown[], number>(
            `DELETE FROM photos WHERE id IN (${qs(c.length)}) AND EXISTS (SELECT 1 FROM files f WHERE f.photo_id = photos.id AND f.role = 'primary' AND f.status = 'missing')
             RETURNING id`
          )
          .pluck()
          .all(...c)
        for (const id of gone) removed.push(id)
      }
    })
    for (const c of chunks(removed)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
    if (removed.length) await core.hooks.emit('photos.removed', { ids: removed })
    core.emit('query.invalidated', { reason: 'purge' })
    core.emit('library.changed', {})
    return { removed: removed.length }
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
    const at = catalogFolderOf(p)
    if (at) return { status: 'inside', target: targetOf(at.idx, at.folder), exact: at.exact, rest: at.rest }
    // Nonexistent/unreadable path outside the library: reported as such.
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
      const rows = core.sql.all<AspectRow>(`SELECT id, width, height FROM photos WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(c))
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
    // Nonexistent path: may still resolve to a catalogued folder via its parent directory.
    const s = await stat(p).catch(() => null)
    const isDir = !!s?.isDirectory()
    const dir = isDir ? p : dirname(p)
    const catalogDir = dir.replace(/\/+$/, '')
    let at = catalogFolderOf(catalogDir)
    if (!at) return { status: 'outside', isDir, exists: !!s }
    const fileIn = (a: NonNullable<typeof at>) => (!isDir && a.exact ? photoAt(a.folder.rootId, a.folder.relPath, basename(p)) : null)
    let photoId = fileIn(at)
    // Inside a library folder but not catalogued yet (watching off, brand-new file or folder): scan just that folder.
    if (s && (!at.exact || (!isDir && photoId === null))) {
      await scanRoot(at.folder.rootId, { folders: [at.rel] }).catch((err) => log.warn('open-file scan failed', String(err)))
      at = catalogFolderOf(catalogDir) ?? at
      photoId = fileIn(at)
    }
    return { status: 'inside', target: targetOf(at.idx, at.folder), photoId }
  },

  'library.missingIn': ({ sel, focusId }) => missingAmong(resolveSelection(sel), focusId),

  async 'library.locateFile'({ photoId, pathToken }) {
    return locateFile(photoId, await resolveToken(pathToken, 'file'))
  },

  'library.confirmLocate': ({ confirm }) => confirmLocate(confirm)
}
