import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { RpcError } from '@shared/rpc'
import type { HandlerModule } from '@shared/contract'
import type { RootDTO, FolderDTO } from '@shared/types'
import { core } from '../ctx'
import { scanRoot } from '../scanner'
import { watchRoot, unwatchRoot } from '../watcher'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { log } from '../../node/log'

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
  }
}
