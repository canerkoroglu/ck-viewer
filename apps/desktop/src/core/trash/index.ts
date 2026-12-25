import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, parse } from 'node:path'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { PutBackDTO, TrashItemDTO } from '@shared/contract'
import type { ColorLabel, MediaType } from '@shared/types'
import { core } from '../ctx'
import { readOnlyRootAt } from '../protected'
import { THUMB_TIERS } from '../db'
import type { PhotoLocator } from '../photos'
import { afterUserChange } from '../mutate'
import { scanRoot } from '../scanner'
import { chunks, nameKey, qs } from '../util'
import { log } from '../../node/log'
import { relInside } from '../../node/volumes'
import {
  applySnapshot,
  captureSnapshots,
  findInRecycleBin,
  findInTrash,
  keepBothName,
  parseSnapshot,
  trashDirsFor,
  TRASH_KEEP_MS,
  type ApplyResult,
  type TrashLookup
} from './logic'

/**
 * Recently Deleted (Core side). `recordTrashed` runs inside asset.trashed before the photo rows go; Put Back moves the
 * file out of the Trash, rescans its folder and re-applies the snapshot to the photo row the scanner creates.
 */

let thumbTable = false
function thumbs() {
  if (!thumbTable) {
    core.thumbs.db.exec(
      `CREATE TABLE IF NOT EXISTS trash_thumbs (trash_id INTEGER PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL) STRICT`
    )
    thumbTable = true
  }
  return core.thumbs
}

interface ItemRow {
  id: number
  root_id: number | null
  rel_dir: string
  original_path: string
  name: string
  size: number
  sidecar_path: string | null
  sidecar_size: number | null
  media_type: MediaType | null
  width: number | null
  height: number | null
  taken_local: number | null
  snapshot: string
  trashed_at: number
  status: 'trashed' | 'restored'
}

interface TrashInfoRow {
  media_type: MediaType
  width: number | null
  height: number | null
  taken_local: number | null
  rel_path: string
  sidecar_size: number | null
}

interface TrashThumbRow {
  mime: string
  data: Buffer
}

/** Owner of the volume `.Trashes/<uid>` folders (the utility process runs as the logged-in user). */
const UID = process.getuid?.() ?? 501

/**
 * Keep what Put Back needs for photos main just moved to the Trash: paths, size, display basics, the user-data
 * snapshot and the best cached thumbnail. Call before the photo rows are deleted.
 */
export function recordTrashed(locs: PhotoLocator[], batchId: number, now: number): void {
  if (!locs.length) return
  const snaps = captureSnapshots(
    core.sql.db,
    locs.map((l) => l.photoId)
  )
  const info = core.sql.q<TrashInfoRow>(
    `SELECT p.media_type, p.width, p.height, p.taken_local, d.rel_path,
       (SELECT s.size FROM files s WHERE s.photo_id = p.id AND s.role = 'sidecar_xmp' AND s.status = 'present' LIMIT 1) AS sidecar_size
     FROM photos p JOIN files f ON f.id = ? JOIN folders d ON d.id = f.folder_id WHERE p.id = ?`
  )
  const ins = core.sql.q(
    `INSERT INTO trash_items(batch_id, photo_id, root_id, rel_dir, original_path, name, size, sidecar_path, sidecar_size, media_type, width, height,
       taken_local, snapshot, trashed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
  const created: { trashId: number; photoId: number }[] = []
  core.sql.tx(() => {
    for (const l of locs) {
      const r = info.get(l.fileId, l.photoId)
      const snap = snaps.get(l.photoId)
      if (!r || !snap) continue
      const id = Number(
        ins.run(
          batchId,
          l.photoId,
          l.rootId,
          r.rel_path,
          l.path,
          l.name,
          l.size,
          l.sidecar,
          l.sidecar ? r.sidecar_size : null,
          r.media_type,
          r.width,
          r.height,
          r.taken_local,
          JSON.stringify(snap),
          now
        ).lastInsertRowid
      )
      created.push({ trashId: id, photoId: l.photoId })
    }
  })
  const thumbDb = thumbs()
  const pick = thumbDb.q<TrashThumbRow>(
    `SELECT mime, data FROM thumbnails WHERE photo_id = ?
     ORDER BY CASE tier WHEN ${THUMB_TIERS.MEDIUM} THEN 0 WHEN ${THUMB_TIERS.SMALL} THEN 1 WHEN ${THUMB_TIERS.EXIF} THEN 2 ELSE 3 END LIMIT 1`
  )
  const put = thumbDb.q('INSERT OR REPLACE INTO trash_thumbs(trash_id, mime, data, created_at) VALUES (?,?,?,?)')
  thumbDb.tx(() => {
    for (const c of created) {
      const row = pick.get(c.photoId)
      if (row) put.run(c.trashId, row.mime, row.data, now)
    }
  })
  core.emit('trash.changed', {})
}

function item(id: number): ItemRow {
  const r = core.sql.get<ItemRow>('SELECT * FROM trash_items WHERE id = ?', id)
  if (!r) throw new RpcError('NOT_FOUND', t('core.trash.gone'))
  return r
}

function liveRoot(rootId: number | null): { id: number; path: string } | null {
  if (rootId === null) return null
  const r = core.sql.get<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE id = ? AND status <> 'removed'`, rootId)
  return r ? { id: r.id, path: r.current_path } : null
}

/** Entries still listed in Recently Deleted (trashed within the keep window). */
const liveCount = (since: number): number => core.sql.val(`SELECT count(*) AS n FROM trash_items WHERE status = 'trashed' AND trashed_at >= ?`, since) ?? 0

export function listTrash(limit: number): { items: TrashItemDTO[]; total: number } {
  const since = Date.now() - TRASH_KEEP_MS
  const total = liveCount(since)
  const rows = core.sql.all<ItemRow>(
    `SELECT * FROM trash_items WHERE status = 'trashed' AND trashed_at >= ? ORDER BY trashed_at DESC, id DESC LIMIT ?`,
    since,
    limit
  )
  const withThumb = new Set<number>()
  const thumbDb = thumbs()
  for (const c of chunks(rows.map((r) => r.id))) {
    for (const trashId of thumbDb.db
      .prepare<unknown[], number>(`SELECT trash_id FROM trash_thumbs WHERE trash_id IN (${qs(c.length)})`)
      .pluck()
      .all(...c))
      withThumb.add(trashId)
  }
  const roots = new Set(core.sql.col(`SELECT id FROM roots WHERE status <> 'removed'`))
  const items = rows.map((r): TrashItemDTO => {
    const s = parseSnapshot(r.snapshot)
    return {
      id: r.id,
      name: r.name,
      originalPath: r.original_path,
      size: r.size,
      deletedAt: r.trashed_at,
      mediaType: r.media_type,
      width: r.width,
      height: r.height,
      takenAt: r.taken_local,
      hasThumb: withThumb.has(r.id),
      rating: s?.rating ?? 0,
      label: (s?.colorLabel ?? null) as ColorLabel | null,
      tagCount: s?.tags.filter((tag) => tag.status === 'accepted').length ?? 0,
      albumCount: s?.albums.length ?? 0,
      inLibrary: r.root_id !== null && roots.has(r.root_id)
    }
  })
  return { items, total }
}

export const trashCount = (): number => liveCount(Date.now() - TRASH_KEEP_MS)

export function trashThumb(id: number): string | null {
  const r = thumbs().q<TrashThumbRow>('SELECT mime, data FROM trash_thumbs WHERE trash_id = ?').get(id)
  return r ? `data:${r.mime};base64,${r.data.toString('base64')}` : null
}

function dropThumbs(ids: number[]): void {
  const thumbDb = thumbs()
  for (const c of chunks(ids)) thumbDb.db.prepare(`DELETE FROM trash_thumbs WHERE trash_id IN (${qs(c.length)})`).run(...c)
}

export function forgetTrash(ids: number[]): number {
  let n = 0
  core.sql.tx(() => {
    for (const c of chunks(ids)) n += core.sql.db.prepare(`DELETE FROM trash_items WHERE id IN (${qs(c.length)})`).run(...c).changes
  })
  dropThumbs(ids)
  if (n) core.emit('trash.changed', {})
  return n
}

/** Expire entries after 30 days (the macOS Trash may have been emptied long since). */
export function gcTrash(now = Date.now()): number {
  const old = core.sql.col(
    `SELECT id FROM trash_items WHERE trashed_at < ? OR (status = 'restored' AND coalesce(restored_at, 0) < ?)`,
    now - TRASH_KEEP_MS,
    now - TRASH_KEEP_MS
  )
  if (!old.length) return 0
  forgetTrash(old)
  log.info('recently deleted expired', { n: old.length })
  return old.length
}

/** The trashed item in the system's Trash: `~/.Trash` and the volume's own (macOS), the drive's Recycle Bin (Windows). */
function findTrashed(originalPath: string, size: number, trashedAt: number): Promise<TrashLookup> {
  if (process.platform === 'win32') return findInRecycleBin(join(parse(originalPath).root, '$Recycle.Bin'), originalPath, size, trashedAt)
  return findInTrash(trashDirsFor(originalPath, homedir(), UID), basename(originalPath), size, trashedAt)
}

/** Move a found item to `dest`, along with dropping the Recycle Bin's record of it. */
async function takeOut(found: { path: string; info?: string }, dest: string): Promise<void> {
  await rename(found.path, dest)
  if (found.info) await rm(found.info, { force: true }).catch((err: unknown) => log.warn('recycle bin record left behind', String(err)))
}

/** Where the trashed original is now (Show in Trash): its path, or the Trash folder when it can't be listed / found. */
export async function locateTrashed(id: number): Promise<{ path: string | null; dir: string }> {
  const r = item(id)
  const hit = await findTrashed(r.original_path, r.size, r.trashed_at)
  return hit && 'path' in hit
    ? { path: hit.path, dir: dirname(hit.path) }
    : { path: null, dir: hit && 'dir' in hit ? hit.dir : trashDirsFor(r.original_path, homedir(), UID)[0] }
}

/** Sidecar name for a renamed primary: `IMG.xmp` → `IMG 2.xmp`, `IMG.CR3.xmp` → `IMG 2.CR3.xmp`. */
function sidecarFor(sidecarName: string, oldName: string, newName: string): string {
  const oldStem = oldName.slice(0, oldName.length - extname(oldName).length)
  const newStem = newName.slice(0, newName.length - extname(newName).length)
  if (sidecarName.toLowerCase() === `${oldName}.xmp`.toLowerCase()) return `${newName}.xmp`
  return sidecarName.startsWith(oldStem) ? newStem + sidecarName.slice(oldStem.length) : sidecarName
}

async function sameFileBack(path: string, size: number): Promise<boolean> {
  // Missing/unreadable path (ENOENT etc.) simply means "not back".
  const s = await stat(path).catch(() => null)
  return !!s?.isFile() && s.size === size
}

/** Photo row for a file path inside a library root (after a scan). */
export function photoAt(rootId: number, relDir: string, name: string): number | null {
  const photoId = core.sql.val(
    `SELECT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id
     WHERE d.root_id = ? AND d.rel_path = ? AND f.role = 'primary' AND f.photo_id IS NOT NULL AND (f.name = ? OR f.name_fold = ?) LIMIT 1`,
    rootId,
    relDir,
    name,
    nameKey(name)
  )
  return photoId ?? null
}

/** Put Back: Trash → original folder (or "name 2.ext" with keepBoth), rescan, re-apply catalog edits. */
export async function putBack(id: number, onConflict: 'ask' | 'keepBoth'): Promise<PutBackDTO> {
  const r = item(id)
  if (r.status !== 'trashed') throw new RpcError('CONFLICT', t('core.trash.alreadyPutBack'))
  const found = await findTrashed(r.original_path, r.size, r.trashed_at)
  let dest = r.original_path
  if (!found || 'error' in found) {
    // Finder's own Put Back (or a manual move) already restored it: only re-link and restore the edits.
    if (!(await sameFileBack(dest, r.size))) return found ? { status: 'needs-access', trashDir: found.dir } : { status: 'not-found' }
  } else {
    // Never move a file into a read-only library folder or a Photos library bundle (Finder's Put Back still can).
    const readOnly = readOnlyRootAt(dest)
    if (readOnly) throw new RpcError('VALIDATION', t('core.fileops.targetReadOnly', { name: readOnly }))
    if (existsSync(dest)) {
      if (onConflict !== 'keepBoth') return { status: 'conflict', path: dest }
      const dir = dirname(dest)
      dest = join(
        dir,
        keepBothName(r.name, (n) => existsSync(join(dir, n)))
      )
    }
    await mkdir(dirname(dest), { recursive: true })
    await takeOut(found, dest)
    if (r.sidecar_path && r.sidecar_size !== null) {
      const sc = await findTrashed(join(dirname(r.original_path), basename(r.sidecar_path)), r.sidecar_size, r.trashed_at)
      const scDest = join(dirname(dest), sidecarFor(basename(r.sidecar_path), r.name, basename(dest)))
      if (sc && 'path' in sc && !existsSync(scDest)) await takeOut(sc, scDest).catch((err: unknown) => log.warn('sidecar put back failed', String(err)))
    }
  }

  let photoId: number | null = null
  let restored: ApplyResult = { tags: 0, albums: 0, labels: 0, missing: 0 }
  const root = liveRoot(r.root_id)
  const relDir = root ? relInside(root.path, dirname(dest)) : null
  if (root && relDir !== null) {
    await scanRoot(root.id, { folders: [relDir] })
    photoId = photoAt(root.id, relDir, basename(dest))
    const snap = parseSnapshot(r.snapshot)
    if (photoId && snap) {
      restored = applySnapshot(core.sql.db, photoId, snap)
      await afterUserChange([photoId])
      if (restored.tags) core.emit('tags.changed', {})
      if (restored.albums) core.emit('albums.changed', {})
      if (restored.labels) core.emit('labels.changed', {})
    }
  }
  core.sql.q(`UPDATE trash_items SET status = 'restored', restored_at = ?, restored_photo_id = ? WHERE id = ?`).run(Date.now(), photoId, id)
  dropThumbs([id])
  core.emit('trash.changed', {})
  core.emit('query.invalidated', { reason: 'put back' })
  core.emit('library.changed', {})
  log.info('put back', { id, relinked: !!photoId, renamed: dest !== r.original_path })
  return { status: 'restored', path: dest, photoId, renamed: dest !== r.original_path, restoredTags: restored.tags, restoredAlbums: restored.albums }
}

let lastGc = 0
export function initTrash(): void {
  core.hooks.on('idle.tick', () => {
    if (Date.now() - lastGc < 3600_000) return
    lastGc = Date.now()
    gcTrash()
  })
}
