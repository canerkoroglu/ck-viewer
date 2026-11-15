import { randomUUID } from 'node:crypto'
import { core } from '../ctx'
import { THUMB_TIERS } from '../db'
import { nameKey } from '../util'
import { log } from '../../node/log'
import { sidecarOwners, takenLocalOf, type ExifThumb, type Fingerprinted, type FoundFile, type Motion, type PrimaryFile } from './plan'
import { markFileMissing, unseenMotionFiles } from './queries'

/** Catalog writes of the scanner: new photos, embedded thumbnails, `.xmp` sidecars and Live Photo motion parts. */

interface PhotoThumb {
  photoId: number
  thumb: ExifThumb
}

/** Store embedded EXIF thumbnails as tier 0 so tiles render before any decode. */
async function storeExifThumbs(items: PhotoThumb[]): Promise<void> {
  if (!items.length) return
  const now = Date.now()
  const upright = items.filter((i) => i.thumb.orientation === 1)
  const rotated = items.filter((i) => i.thumb.orientation !== 1)
  const rotatedOut: { photoId: number; data: Uint8Array; mime: string }[] = []
  if (rotated.length) {
    try {
      const res = await core.media.call<Uint8Array[]>('orientJpegs', {
        items: rotated.map((r) => ({ jpeg: r.thumb.jpeg, orientation: r.thumb.orientation }))
      })
      res.forEach((data, i) => data && rotatedOut.push({ photoId: rotated[i].photoId, data, mime: 'image/webp' }))
    } catch (err) {
      log.warn('orientJpegs failed', err)
    }
  }
  const ins = core.thumbs.q(
    `INSERT INTO thumbnails(photo_id, tier, version, mime, width, height, data, last_access) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(photo_id, tier) DO UPDATE SET data = excluded.data, version = excluded.version, mime = excluded.mime`
  )
  const all = [...upright.map((u) => ({ photoId: u.photoId, data: u.thumb.jpeg, mime: 'image/jpeg' })), ...rotatedOut]
  core.thumbs.tx(() => {
    for (const t of all) ins.run(t.photoId, THUMB_TIERS.EXIF, 1, t.mime, 0, 0, Buffer.from(t.data), now)
  })
  const upd = core.sql.q('UPDATE photos SET thumb_rev = 1 WHERE id = ? AND thumb_rev = 0')
  core.sql.tx(() => {
    for (const t of all) upd.run(t.photoId)
  })
}

/** Create one photo per new primary file (FTS-dirty), then store embedded thumbnails. Returns the new photo ids. */
export async function registerNew(files: Fingerprinted[], scanId: number): Promise<number[]> {
  if (!files.length) return []
  const now = Date.now()
  const ids: number[] = []
  const thumbs: PhotoThumb[] = []
  const insPhoto = core.sql.q(`INSERT INTO photos(uuid, media_type, format, taken_local, taken_source, imported_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
  const insFile = core.sql.q(
    `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, quick_hash, status, seen_scan_id)
     VALUES (?,?, 'primary', ?,?,?,?,?,?,?,?, 'present', ?)
     ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, size = excluded.size, mtime_ms = excluded.mtime_ms,
       quick_hash = excluded.quick_hash, role = 'primary', status = 'present', missing_since = NULL, seen_scan_id = excluded.seen_scan_id`
  )
  const fts = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  core.sql.tx(() => {
    for (const f of files) {
      const pid = Number(insPhoto.run(randomUUID(), f.mt, f.ext, takenLocalOf(f.mtimeMs), 'mtime', now, now).lastInsertRowid)
      insFile.run(f.folderId, pid, f.name, nameKey(f.name), f.ext, f.size, f.mtimeMs, f.ctimeMs, f.inode, f.quickHash, scanId)
      fts.run(pid)
      ids.push(pid)
      if (f.thumb) thumbs.push({ photoId: pid, thumb: f.thumb })
    }
  })
  await storeExifThumbs(thumbs)
  return ids
}

/** Link `.xmp` sidecars to their owner photo (see `sidecarOwners`); a sidecar edited by another app re-imports metadata. */
export function linkSidecars(sidecars: FoundFile[], scanId: number): void {
  if (!sidecars.length) return
  const byFolder = new Map<number, FoundFile[]>()
  for (const s of sidecars) {
    const list = byFolder.get(s.folderId)
    if (list) list.push(s)
    else byFolder.set(s.folderId, [s])
  }
  const prevMtime = core.sql.q<{ mtime_ms: number }>('SELECT mtime_ms FROM files WHERE folder_id = ? AND name = ?')
  for (const [folderId, list] of byFolder) {
    const ownerOf = sidecarOwners(
      core.sql.all<PrimaryFile>(`SELECT name, photo_id, ext FROM files WHERE folder_id = ? AND role = 'primary' AND photo_id IS NOT NULL`, folderId)
    )
    const up = core.sql.q(
      `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, status, seen_scan_id)
       VALUES (?,?, 'sidecar_xmp', ?,?, 'xmp', ?,?,?,?, 'present', ?)
       ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, size = excluded.size, mtime_ms = excluded.mtime_ms,
         status = 'present', seen_scan_id = excluded.seen_scan_id`
    )
    const changedPhotos: number[] = []
    core.sql.tx(() => {
      for (const s of list) {
        const owner = ownerOf(s.name)
        const prev = prevMtime.get(folderId, s.name)
        // Sidecar name_fold is plain lower-case (no NFC), unlike primaries.
        up.run(folderId, owner?.photo_id ?? null, s.name, s.name.toLowerCase(), s.size, s.mtimeMs, s.ctimeMs, s.inode, scanId)
        if (owner && prev && prev.mtime_ms !== s.mtimeMs) changedPhotos.push(owner.photo_id)
      }
    })
    if (changedPhotos.length) void core.hooks.emit('photos.added', { ids: changedPhotos })
  }
}

interface PriorFile {
  id: number
  role: string
  photo_id: number | null
}

/**
 * Attaches paired motion files to their stills (files role 'sidecar_other', photos.has_live) after registration,
 * absorbs motion parts that an earlier version catalogued as separate videos, and marks vanished motion files
 * missing. Returns ids of absorbed video photos (removed from the catalog).
 */
export function linkMotion(motions: Motion[], scanId: number, visitedFolderIds: number[]): number[] {
  const removed: number[] = []
  const owner = core.sql.q<{ photo_id: number }>(`SELECT photo_id FROM files WHERE folder_id = ? AND name = ? AND role = 'primary' AND photo_id IS NOT NULL`)
  const prior = core.sql.q<PriorFile>('SELECT id, role, photo_id FROM files WHERE folder_id = ? AND name = ?')
  const up = core.sql.q(
    `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, status, seen_scan_id)
     VALUES (?,?, 'sidecar_other', ?,?,?,?,?,?,?, 'present', ?)
     ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, role = 'sidecar_other', size = excluded.size,
       mtime_ms = excluded.mtime_ms, ctime_ms = excluded.ctime_ms, inode = excluded.inode, status = 'present', missing_since = NULL,
       seen_scan_id = excluded.seen_scan_id`
  )
  const live = core.sql.q('UPDATE photos SET has_live = 1 WHERE id = ? AND has_live = 0')
  const now = Date.now()
  core.sql.tx(() => {
    for (const m of motions) {
      const o = owner.get(m.file.folderId, m.still)
      if (!o) continue
      const ex = prior.get(m.file.folderId, m.file.name)
      if (ex?.role === 'primary' && ex.photo_id && ex.photo_id !== o.photo_id) {
        core.sql.q('DELETE FROM photos WHERE id = ?').run(ex.photo_id)
        removed.push(ex.photo_id)
      }
      const f = m.file
      up.run(f.folderId, o.photo_id, f.name, nameKey(f.name), f.ext, f.size, f.mtimeMs, f.ctimeMs, f.inode, scanId)
      live.run(o.photo_id)
    }
    // Motion files that disappeared from visited folders.
    for (const g of unseenMotionFiles(scanId, visitedFolderIds)) {
      markFileMissing(g.id, now)
      if (g.photo_id)
        core.sql
          .q(`UPDATE photos SET has_live = EXISTS(SELECT 1 FROM files WHERE photo_id = ? AND role = 'sidecar_other' AND status = 'present') WHERE id = ?`)
          .run(g.photo_id, g.photo_id)
    }
  })
  if (removed.length) {
    const thumbs = core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (SELECT value FROM json_each(?))`)
    thumbs.run(JSON.stringify(removed))
  }
  return removed
}
