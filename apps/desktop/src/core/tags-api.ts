import { core } from './ctx'
import * as model from './tags/model'
import * as albums from './tags/albums'

/**
 * Stable Core-side API for other slices (importers): tags and albums without going through RPC.
 * Functions run in their own transaction (nesting inside an outer `core.sql.tx` is fine) and emit
 * `tags.changed` / `albums.changed` (coalesced). They do NOT bump `user_rev`; callers that change
 * user state call `afterUserChange(ids)` themselves.
 */

let pending: { tags: boolean; albums: boolean } | null = null
/** Coalesce change events from bulk callers into one emit per tick. */
export function notifyOrganize(kind: 'tags' | 'albums'): void {
  if (!pending) {
    pending = { tags: false, albums: false }
    setTimeout(() => {
      const p = pending!
      pending = null
      if (p.tags) core.emit('tags.changed', {})
      if (p.albums) core.emit('albums.changed', {})
    }, 50)
  }
  pending[kind] = true
}

const tx = <T>(fn: () => T): T => (core.sql.db.inTransaction ? fn() : core.sql.tx(fn))

/** Find-or-create every segment of a tag path; returns the leaf tag id. */
export function ensureTagPath(segments: string[], kind: 'user' | 'imported' = 'user'): number {
  const id = tx(() => model.ensureTagPath(core.sql.db, segments, kind))
  notifyOrganize('tags')
  return id
}

/** Accept tags on photos (idempotent; suggested/rejected rows are upgraded to accepted with `source`). */
export function assignTags(photoIds: number[], tagIds: number[], source: 'user' | 'xmp' | 'iptc' | 'import'): void {
  if (!photoIds.length || !tagIds.length) return
  tx(() => model.assignTags(core.sql.db, photoIds, tagIds, source))
  notifyOrganize('tags')
}

/** Create a manual album (kind 'album'); `parentId` must be an album folder. */
export function createAlbum(name: string, parentId: number | null = null, source?: string): number {
  const id = tx(() => albums.createAlbum(core.sql.db, name, parentId, 'album', source ?? null))
  notifyOrganize('albums')
  return id
}

/** Create an album folder (kind 'folder') that can hold albums, folders and smart albums. */
export function createAlbumFolder(name: string, parentId: number | null = null, source?: string): number {
  const id = tx(() => albums.createAlbum(core.sql.db, name, parentId, 'folder', source ?? null))
  notifyOrganize('albums')
  return id
}

/** Append photos (in the given order) to an album; existing members keep their position. */
export function addToAlbum(albumId: number, photoIds: number[]): void {
  if (!photoIds.length) return
  tx(() => albums.addToAlbum(core.sql.db, albumId, photoIds))
  notifyOrganize('albums')
}
