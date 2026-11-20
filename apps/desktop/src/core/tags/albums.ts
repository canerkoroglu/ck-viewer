import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { insertCollections, type CollectionRow } from './collections'

/**
 * Manual albums and album folders (COL-01). Ordering uses fractional `position` values so a move
 * touches only the moved rows; positions are renumbered when gaps become too small.
 */

export interface AlbumRow {
  id: number
  uuid: string
  parent_id: number | null
  kind: 'album' | 'folder'
  name: string
  cover_photo_id: number | null
  sort_mode: string
  position: number
  source: string | null
  created_at: number
  updated_at: number
}

const EPS = 1e-9

export function getAlbum(db: Database, id: number): AlbumRow | undefined {
  return db.prepare<unknown[], AlbumRow>('SELECT * FROM albums WHERE id = ?').get(id)
}

/** User-typed album/folder name: NFC, trimmed, capped. */
const cleanName = (name: string): string => name.normalize('NFC').trim().slice(0, 300)

/** First member in album order, or null for an empty album. */
function firstPhoto(db: Database, albumId: number): number | null {
  return db.prepare<unknown[], number>('SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY position LIMIT 1').pluck().get(albumId) ?? null
}

interface PositionRow {
  id: number
  position: number
}

function mustAlbum(db: Database, id: number): AlbumRow {
  const a = getAlbum(db, id)
  if (!a) throw new RpcError('NOT_FOUND', t('core.albums.notFound'))
  return a
}

function checkParent(db: Database, parentId: number | null): void {
  if (parentId === null) return
  const p = mustAlbum(db, parentId)
  if (p.kind !== 'folder') throw new RpcError('VALIDATION', t('core.albums.nestOnlyInFolders'))
}

export function createAlbum(
  db: Database,
  name: string,
  parentId: number | null = null,
  kind: 'album' | 'folder' = 'album',
  source: string | null = null
): number {
  const n = cleanName(name)
  if (!n) throw new RpcError('VALIDATION', t('core.albums.nameEmpty'))
  checkParent(db, parentId)
  const now = Date.now()
  const last = db
    .prepare<unknown[], number | null>('SELECT max(position) AS m FROM albums WHERE ifnull(parent_id, 0) = ?')
    .pluck()
    .get(parentId ?? 0)
  return Number(
    db
      .prepare('INSERT INTO albums(uuid, parent_id, kind, name, position, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(randomUUID(), parentId, kind, n, (last ?? 0) + 1, source, now, now).lastInsertRowid
  )
}

export function renameAlbum(db: Database, id: number, name: string): void {
  const n = cleanName(name)
  if (!n) throw new RpcError('VALIDATION', t('core.albums.nameEmpty'))
  db.prepare('UPDATE albums SET name = ?, updated_at = ? WHERE id = ?').run(n, Date.now(), mustAlbum(db, id).id)
}

/** Ids of an album and every album nested below it. */
export function albumSubtree(db: Database, id: number): number[] {
  return db
    .prepare<unknown[], number>(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT a.id FROM albums a JOIN t ON a.parent_id = t.id) SELECT id FROM t`)
    .pluck()
    .all(id)
}

/** Position strictly between the neighbours around `beforeId` (null = append) among `rows`. */
function slot(rows: PositionRow[], beforeId: number | null, count: number): { lo: number; hi: number } | null {
  if (beforeId === null) {
    const lo = rows.length ? rows[rows.length - 1].position : 0
    return { lo, hi: lo + count + 1 }
  }
  const idx = rows.findIndex((r) => r.id === beforeId)
  if (idx < 0) return slot(rows, null, count)
  const hi = rows[idx].position
  const lo = idx > 0 ? rows[idx - 1].position : hi - count - 1
  if ((hi - lo) / (count + 1) < EPS) return null
  return { lo, hi }
}

/** Move an album/folder under `parentId` (null = top level), before sibling `beforeId` (null = end). */
export function moveAlbum(db: Database, id: number, parentId: number | null, beforeId: number | null = null): void {
  mustAlbum(db, id)
  checkParent(db, parentId)
  if (parentId !== null && albumSubtree(db, id).includes(parentId)) throw new RpcError('VALIDATION', t('core.albums.folderIntoSelf'))
  const sibs = () =>
    db
      .prepare<unknown[], PositionRow>('SELECT id, position FROM albums WHERE ifnull(parent_id, 0) = ? AND id <> ? ORDER BY position, id')
      .all(parentId ?? 0, id)
  let rows = sibs()
  let s = slot(rows, beforeId, 1)
  if (!s) {
    const up = db.prepare('UPDATE albums SET position = ? WHERE id = ?')
    rows.forEach((r, i) => up.run(i + 1, r.id))
    rows = sibs()
    s = slot(rows, beforeId, 1)!
  }
  db.prepare('UPDATE albums SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?').run(parentId, (s.lo + s.hi) / 2, Date.now(), id)
}

/** Append photos (in the given order) to an album; existing members keep their position. Returns how many were added. */
export function addToAlbum(db: Database, albumId: number, photoIds: number[]): number {
  const a = mustAlbum(db, albumId)
  if (a.kind !== 'album') throw new RpcError('VALIDATION', t('core.albums.addOnlyToAlbums'))
  let pos = db.prepare<unknown[], number | null>('SELECT max(position) AS m FROM album_photos WHERE album_id = ?').pluck().get(albumId) ?? 0
  const ins = db.prepare('INSERT OR IGNORE INTO album_photos(album_id, photo_id, position, added_at) VALUES (?,?,?,?)')
  const now = Date.now()
  let n = 0
  for (const p of new Set(photoIds)) {
    const r = ins.run(albumId, p, pos + 1, now)
    if (r.changes) {
      pos += 1
      n++
    }
  }
  if (n) {
    db.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').run(now, albumId)
    if (a.cover_photo_id === null) {
      // Rows were just inserted in this transaction, so the album has a first photo.
      db.prepare('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(firstPhoto(db, albumId), albumId)
    }
  }
  return n
}

export interface AlbumPhotoRow {
  album_id: number
  photo_id: number
  position: number
  added_at: number
}

export function albumPhotoRows(db: Database, albumId: number, photoIds: number[]): AlbumPhotoRow[] {
  return db
    .prepare<unknown[], AlbumPhotoRow>('SELECT * FROM album_photos WHERE album_id = ? AND photo_id IN (SELECT value FROM json_each(?))')
    .all(albumId, JSON.stringify(photoIds))
}

export function removeFromAlbum(db: Database, albumId: number, photoIds: number[]): AlbumPhotoRow[] {
  const rows = albumPhotoRows(db, albumId, photoIds)
  db.prepare('DELETE FROM album_photos WHERE album_id = ? AND photo_id IN (SELECT value FROM json_each(?))').run(albumId, JSON.stringify(photoIds))
  const a = getAlbum(db, albumId)
  if (a?.cover_photo_id !== null && a?.cover_photo_id !== undefined && photoIds.includes(a.cover_photo_id)) {
    db.prepare('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(firstPhoto(db, albumId), albumId)
  }
  return rows
}

export function restoreAlbumPhotos(db: Database, rows: AlbumPhotoRow[]): void {
  const ins = db.prepare('INSERT OR REPLACE INTO album_photos(album_id, photo_id, position, added_at) VALUES (?,?,?,?)')
  for (const r of rows) ins.run(r.album_id, r.photo_id, r.position, r.added_at)
}

/** Manual order: move `photoIds` (in that order) before `beforeId` (null = end of album). */
export function reorderAlbum(db: Database, albumId: number, photoIds: number[], beforeId: number | null): void {
  const moving = new Set(photoIds)
  if (beforeId !== null && moving.has(beforeId)) return
  const others = () =>
    db
      .prepare<unknown[], PositionRow>('SELECT photo_id AS id, position FROM album_photos WHERE album_id = ? ORDER BY position, photo_id')
      .all(albumId)
      .filter((r) => !moving.has(r.id))
  let rows = others()
  let s = slot(rows, beforeId, photoIds.length)
  if (!s) {
    const all = db.prepare<unknown[], number>('SELECT photo_id FROM album_photos WHERE album_id = ? ORDER BY position, photo_id').pluck().all(albumId)
    const up = db.prepare('UPDATE album_photos SET position = ? WHERE album_id = ? AND photo_id = ?')
    all.forEach((photoId, i) => up.run(i + 1, albumId, photoId))
    rows = others()
    s = slot(rows, beforeId, photoIds.length)!
  }
  const step = (s.hi - s.lo) / (photoIds.length + 1)
  const up = db.prepare('UPDATE album_photos SET position = ? WHERE album_id = ? AND photo_id = ?')
  photoIds.forEach((p, i) => up.run(s.lo + step * (i + 1), albumId, p))
  db.prepare('UPDATE albums SET sort_mode = ?, updated_at = ? WHERE id = ?').run('manual', Date.now(), albumId)
}

export interface AlbumSnapshot {
  albums: AlbumRow[]
  photos: AlbumPhotoRow[]
  collections: CollectionRow[]
}

/** Capture an album subtree (albums, memberships, smart albums inside folders) for undo of delete. */
export function snapshotAlbum(db: Database, id: number): AlbumSnapshot {
  const ids = JSON.stringify(albumSubtree(db, id))
  return {
    albums: db
      .prepare<unknown[], AlbumRow>(
        `WITH RECURSIVE t(id, d) AS (SELECT ?, 0 UNION ALL SELECT a.id, t.d + 1 FROM albums a JOIN t ON a.parent_id = t.id)
         SELECT a.* FROM albums a JOIN t ON t.id = a.id ORDER BY t.d`
      )
      .all(id),
    photos: db.prepare<unknown[], AlbumPhotoRow>('SELECT * FROM album_photos WHERE album_id IN (SELECT value FROM json_each(?))').all(ids),
    collections: db.prepare<unknown[], CollectionRow>('SELECT * FROM collections WHERE parent_album_id IN (SELECT value FROM json_each(?))').all(ids)
  }
}

export function restoreAlbum(db: Database, s: AlbumSnapshot): void {
  const ins = db.prepare(
    `INSERT INTO albums(id, uuid, parent_id, kind, name, cover_photo_id, sort_mode, position, source, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  )
  for (const a of s.albums) ins.run(a.id, a.uuid, a.parent_id, a.kind, a.name, a.cover_photo_id, a.sort_mode, a.position, a.source, a.created_at, a.updated_at)
  const insP = db.prepare(
    'INSERT OR IGNORE INTO album_photos(album_id, photo_id, position, added_at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM photos WHERE id = ?)'
  )
  for (const p of s.photos) insP.run(p.album_id, p.photo_id, p.position, p.added_at, p.photo_id)
  insertCollections(db, s.collections)
}

export function deleteAlbum(db: Database, id: number): void {
  db.prepare('DELETE FROM albums WHERE id = ?').run(mustAlbum(db, id).id)
}
