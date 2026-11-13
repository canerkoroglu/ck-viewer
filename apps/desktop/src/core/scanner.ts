import { opendir, lstat, open, stat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createXXHash128, type IHasher } from 'hash-wasm'
import { extOf, isExcludedDir, mediaTypeOf, stemOf } from '@shared/formats'
import { extractExifThumb } from '@shared/exif-thumb'
import type { MediaType } from '@shared/types'
import { core } from './ctx'
import { THUMB_TIERS } from './db'
import { log } from '../node/log'

/**
 * Library scanner (SYSTEM_ARCHITECTURE §7): BFS walk, unchanged-file skip by (size, mtime),
 * xxh3-128 quick fingerprint, move detection by (size, quick_hash), embedded EXIF thumbnail fast path.
 */

const HEAD = 64 * 1024
const RAW_HEAD = 512 * 1024
const STAT_CONCURRENCY = 32

interface FoundFile {
  folderId: number
  relPath: string
  name: string
  ext: string
  mt: MediaType | 'sidecar'
  size: number
  mtimeMs: number
  ctimeMs: number
  inode: string
}

interface Fingerprint {
  quickHash: Buffer
  thumb: { jpeg: Uint8Array; orientation: number } | null
}

interface ExistingFile {
  id: number
  size: number
  mtime_ms: number
  status: string
  photo_id: number | null
}

export interface ScanStats {
  added: number
  updated: number
  moved: number
  missing: number
  folders: number
}

const scanning = new Map<number, Promise<ScanStats>>()
let hasher: IHasher | null = null

async function fingerprint(path: string, size: number, wantThumb: boolean, isRaw: boolean): Promise<Fingerprint> {
  const fh = await open(path, 'r')
  try {
    const headLen = Math.min(size, wantThumb && isRaw ? RAW_HEAD : HEAD)
    const head = Buffer.allocUnsafe(headLen)
    await fh.read(head, 0, headLen, 0)
    let tail: Buffer | null = null
    if (size > HEAD * 2) {
      tail = Buffer.allocUnsafe(HEAD)
      await fh.read(tail, 0, HEAD, size - HEAD)
    }
    hasher ??= await createXXHash128()
    hasher.init()
    const sz = Buffer.alloc(8)
    sz.writeBigUInt64LE(BigInt(size))
    hasher.update(sz)
    hasher.update(head.subarray(0, Math.min(HEAD, headLen)))
    if (tail) hasher.update(tail)
    const quickHash = Buffer.from(hasher.digest('binary'))
    const thumb = wantThumb ? extractExifThumb(head) : null
    return { quickHash, thumb }
  } finally {
    await fh.close()
  }
}

function upsertFolder(rootId: number, relPath: string, parentId: number | null, mtimeMs: number): number {
  const name = relPath ? basename(relPath) : ''
  const row = core.sql.q('SELECT id FROM folders WHERE root_id = ? AND rel_path = ?').get(rootId, relPath) as { id: number } | undefined
  if (row) {
    core.sql.q(`UPDATE folders SET mtime_ms = ?, status = 'present' WHERE id = ?`).run(Math.floor(mtimeMs), row.id)
    return row.id
  }
  return Number(
    core.sql
      .q('INSERT INTO folders(root_id, parent_id, rel_path, name, mtime_ms) VALUES (?,?,?,?,?)')
      .run(rootId, parentId, relPath, name, Math.floor(mtimeMs)).lastInsertRowid
  )
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    })
  )
  return out
}

/** Store embedded EXIF thumbnails as tier 0 so tiles render before any decode. */
async function storeExifThumbs(items: { photoId: number; thumb: { jpeg: Uint8Array; orientation: number } }[]): Promise<void> {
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

interface RootRow {
  id: number
  current_path: string
  status: string
}

/**
 * Scan a root (or only the given relative folders). Newly discovered sub-folders are always walked.
 * Concurrent requests for the same root coalesce into the running scan.
 */
export function scanRoot(rootId: number, opts: { folders?: string[] } = {}): Promise<ScanStats> {
  const running = scanning.get(rootId)
  if (running) return running.then(() => (opts.folders ? doScan(rootId, opts) : running))
  const p = doScan(rootId, opts).finally(() => scanning.delete(rootId))
  scanning.set(rootId, p)
  return p
}

export function isScanning(): boolean {
  return scanning.size > 0
}

let invalidateTimer: ReturnType<typeof setTimeout> | null = null
function invalidateSoon(): void {
  if (invalidateTimer) return
  invalidateTimer = setTimeout(() => {
    invalidateTimer = null
    core.emit('query.invalidated', { reason: 'scan' })
    core.emit('library.changed', {})
  }, 1200)
}

async function doScan(rootId: number, opts: { folders?: string[] }): Promise<ScanStats> {
  const root = core.sql.q('SELECT id, current_path, status FROM roots WHERE id = ?').get(rootId) as RootRow | undefined
  if (!root || root.status === 'removed') throw new Error('root not found')
  const stats: ScanStats = { added: 0, updated: 0, moved: 0, missing: 0, folders: 0 }
  try {
    const st = await stat(root.current_path)
    if (!st.isDirectory()) throw new Error('not a directory')
    if (root.status !== 'online') {
      core.sql.q(`UPDATE roots SET status = 'online' WHERE id = ?`).run(rootId)
    }
  } catch {
    core.sql.q(`UPDATE roots SET status = 'offline' WHERE id = ?`).run(rootId)
    core.emit('library.changed', {})
    return stats
  }

  const scanId = Date.now()
  const firstScan = !(core.sql.q('SELECT 1 FROM folders WHERE root_id = ? LIMIT 1').get(rootId) as unknown)
  const known = new Set(
    (core.sql.q('SELECT rel_path FROM folders WHERE root_id = ?').all(rootId) as { rel_path: string }[]).map((r) => r.rel_path)
  )
  const partial = !!opts.folders?.length
  const queue: { rel: string; parentId: number | null }[] = []
  for (const rel of opts.folders ?? ['']) {
    const parent = rel ? (core.sql.q('SELECT id FROM folders WHERE root_id = ? AND rel_path = ?').get(rootId, rel.split('/').slice(0, -1).join('/')) as { id: number } | undefined) : undefined
    queue.push({ rel, parentId: parent?.id ?? null })
  }
  const visited: string[] = []
  const deferred: (FoundFile & Fingerprint)[] = []
  const sidecars: FoundFile[] = []
  const newIds: number[] = []
  const changedIds: number[] = []

  while (queue.length) {
    const { rel, parentId } = queue.shift()!
    const abs = rel ? join(root.current_path, rel) : root.current_path
    let dirStat
    try {
      dirStat = await stat(abs)
    } catch {
      continue // vanished: handled by missing sweep for visited parent
    }
    const folderId = upsertFolder(rootId, rel, parentId, dirStat.mtimeMs)
    visited.push(rel)
    stats.folders++
    const subdirs: string[] = []
    const files: string[] = []
    try {
      const dir = await opendir(abs, { bufferSize: 256 })
      for await (const ent of dir) {
        if (ent.isDirectory()) {
          if (!isExcludedDir(ent.name)) subdirs.push(ent.name)
        } else if (ent.isFile() && !ent.name.startsWith('._') && !ent.name.startsWith('.')) {
          const ext = extOf(ent.name)
          if (mediaTypeOf(ext) || ext === 'xmp') files.push(ent.name)
        }
      }
    } catch (err) {
      log.warn('opendir failed', { rel, err: String(err) })
      continue
    }
    for (const s of subdirs) {
      const childRel = rel ? `${rel}/${s}` : s
      if (!partial || !known.has(childRel) || opts.folders?.some((f) => childRel.startsWith(f + '/'))) {
        queue.push({ rel: childRel, parentId: folderId })
      }
    }
    if (!files.length) continue

    const existing = new Map(
      (core.sql.q('SELECT id, name, size, mtime_ms, status, photo_id FROM files WHERE folder_id = ?').all(folderId) as (ExistingFile & {
        name: string
      })[]).map((r) => [r.name, r])
    )
    const found = await mapLimit(files, STAT_CONCURRENCY, async (name): Promise<FoundFile | null> => {
      try {
        const s = await lstat(join(abs, name), { bigint: true })
        const ext = extOf(name)
        return {
          folderId,
          relPath: rel,
          name,
          ext,
          mt: ext === 'xmp' ? 'sidecar' : mediaTypeOf(ext)!,
          size: Number(s.size),
          mtimeMs: Number(s.mtimeNs / 1000000n),
          ctimeMs: Number(s.ctimeNs / 1000000n),
          inode: s.ino.toString()
        }
      } catch {
        return null
      }
    })

    const unchanged: number[] = []
    const toFingerprint: FoundFile[] = []
    const changed: { file: FoundFile; ex: ExistingFile }[] = []
    for (const f of found) {
      if (!f) continue
      if (f.mt === 'sidecar') {
        sidecars.push(f)
        continue
      }
      const ex = existing.get(f.name)
      if (ex && ex.size === f.size && ex.mtime_ms === f.mtimeMs) unchanged.push(ex.id)
      else if (ex) changed.push({ file: f, ex })
      else toFingerprint.push(f)
    }
    if (unchanged.length) {
      const q = core.sql.q(`UPDATE files SET seen_scan_id = ?, status = 'present', missing_since = NULL WHERE id = ?`)
      core.sql.tx(() => {
        for (const id of unchanged) q.run(scanId, id)
      })
    }
    // Changed content: refresh fingerprint, keep user data, re-run derived tasks.
    for (const { file, ex } of changed) {
      try {
        const fp = await fingerprint(join(abs, file.name), file.size, false, false)
        core.sql
          .q(`UPDATE files SET size = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, quick_hash = ?, content_hash = NULL, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`)
          .run(file.size, file.mtimeMs, file.ctimeMs, file.inode, fp.quickHash, scanId, ex.id)
        if (ex.photo_id) {
          core.sql.q('UPDATE photos SET thumb_rev = 0, updated_at = ? WHERE id = ?').run(Date.now(), ex.photo_id)
          changedIds.push(ex.photo_id)
        }
        stats.updated++
      } catch (err) {
        log.warn('fingerprint failed', { name: file.name, err: String(err) })
      }
    }
    const fps = await mapLimit(toFingerprint, 8, async (f) => {
      try {
        return { ...f, ...(await fingerprint(join(abs, f.name), f.size, true, f.mt === 'raw')) }
      } catch {
        return null
      }
    })
    const ready = fps.filter((x): x is FoundFile & Fingerprint => !!x)
    if (firstScan) {
      const ids = await registerNew(ready, scanId)
      newIds.push(...ids)
      stats.added += ids.length
      invalidateSoon()
    } else deferred.push(...ready)
  }

  // Missing sweep limited to visited folders, then move detection against deferred new files.
  const visitedIds = visited.length
    ? (core.sql.db
        .prepare(`SELECT id FROM folders WHERE root_id = ? AND rel_path IN (${visited.map(() => '?').join(',')})`)
        .all(rootId, ...visited) as { id: number }[]).map((r) => r.id)
    : []
  const missingRows: { id: number; size: number; quick_hash: Buffer | null; photo_id: number | null }[] = []
  for (let i = 0; i < visitedIds.length; i += 500) {
    const chunk = visitedIds.slice(i, i + 500)
    missingRows.push(
      ...(core.sql.db
        .prepare(
          `SELECT id, size, quick_hash, photo_id FROM files WHERE role = 'primary' AND status = 'present' AND seen_scan_id < ?
           AND folder_id IN (${chunk.map(() => '?').join(',')})`
        )
        .all(scanId, ...chunk) as typeof missingRows)
    )
  }
  if (!partial) {
    // Folders that disappeared entirely.
    const goneFolders = core.sql
      .q(`SELECT id FROM folders WHERE root_id = ? AND status = 'present'`)
      .all(rootId) as { id: number }[]
    const visitedSet = new Set(visitedIds)
    const gone = goneFolders.filter((f) => !visitedSet.has(f.id)).map((f) => f.id)
    for (let i = 0; i < gone.length; i += 500) {
      const chunk = gone.slice(i, i + 500)
      core.sql.db.prepare(`UPDATE folders SET status = 'missing' WHERE id IN (${chunk.map(() => '?').join(',')})`).run(...chunk)
      missingRows.push(
        ...(core.sql.db
          .prepare(`SELECT id, size, quick_hash, photo_id FROM files WHERE role = 'primary' AND status = 'present' AND folder_id IN (${chunk.map(() => '?').join(',')})`)
          .all(...chunk) as typeof missingRows)
      )
    }
  }

  const bySig = new Map<string, typeof missingRows>()
  for (const m of missingRows) {
    if (!m.quick_hash) continue
    const k = `${m.size}:${m.quick_hash.toString('hex')}`
    const arr = bySig.get(k) ?? []
    arr.push(m)
    bySig.set(k, arr)
  }
  const stillNew: (FoundFile & Fingerprint)[] = []
  const relinked = new Set<number>()
  for (const f of deferred) {
    const cands = bySig.get(`${f.size}:${f.quickHash.toString('hex')}`)
    if (cands?.length === 1 && !relinked.has(cands[0].id)) {
      const m = cands[0]
      core.sql
        .q(`UPDATE files SET folder_id = ?, name = ?, name_fold = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`)
        .run(f.folderId, f.name, f.name.normalize('NFC').toLowerCase(), f.mtimeMs, f.ctimeMs, f.inode, scanId, m.id)
      relinked.add(m.id)
      stats.moved++
    } else stillNew.push(f)
  }
  if (stillNew.length) {
    const ids = await registerNew(stillNew, scanId)
    newIds.push(...ids)
    stats.added += ids.length
  }
  const now = Date.now()
  const markMissing = core.sql.q(`UPDATE files SET status = 'missing', missing_since = ? WHERE id = ?`)
  core.sql.tx(() => {
    for (const m of missingRows) {
      if (relinked.has(m.id)) continue
      markMissing.run(now, m.id)
      stats.missing++
    }
  })

  linkSidecars(sidecars, scanId)
  core.sql
    .q(
      `UPDATE folders SET photo_count = (SELECT count(*) FROM files f WHERE f.folder_id = folders.id AND f.role = 'primary' AND f.status = 'present')
       WHERE root_id = ?`
    )
    .run(rootId)
  core.sql.q('UPDATE roots SET last_scan_at = ? WHERE id = ?').run(now, rootId)

  if (newIds.length) await core.hooks.emit('photos.added', { ids: newIds })
  if (changedIds.length) await core.hooks.emit('photos.added', { ids: changedIds })
  core.emit('query.invalidated', { reason: 'scan' })
  core.emit('library.changed', {})
  log.info('scan finished', { rootId, ...stats })
  return stats
}

async function registerNew(files: (FoundFile & Fingerprint)[], scanId: number): Promise<number[]> {
  if (!files.length) return []
  const now = Date.now()
  const ids: number[] = []
  const thumbs: { photoId: number; thumb: { jpeg: Uint8Array; orientation: number } }[] = []
  const insPhoto = core.sql.q(
    `INSERT INTO photos(uuid, media_type, format, taken_local, taken_source, imported_at, updated_at) VALUES (?,?,?,?,?,?,?)`
  )
  const insFile = core.sql.q(
    `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, quick_hash, status, seen_scan_id)
     VALUES (?,?, 'primary', ?,?,?,?,?,?,?,?, 'present', ?)
     ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, size = excluded.size, mtime_ms = excluded.mtime_ms,
       quick_hash = excluded.quick_hash, status = 'present', missing_since = NULL, seen_scan_id = excluded.seen_scan_id`
  )
  const fts = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  core.sql.tx(() => {
    for (const f of files) {
      const offset = new Date(f.mtimeMs).getTimezoneOffset()
      const takenLocal = f.mtimeMs - offset * 60000
      const pid = Number(insPhoto.run(randomUUID(), f.mt, f.ext, takenLocal, 'mtime', now, now).lastInsertRowid)
      insFile.run(f.folderId, pid, f.name, f.name.normalize('NFC').toLowerCase(), f.ext, f.size, f.mtimeMs, f.ctimeMs, f.inode, f.quickHash, scanId)
      fts.run(pid)
      ids.push(pid)
      if (f.thumb) thumbs.push({ photoId: pid, thumb: f.thumb })
    }
  })
  await storeExifThumbs(thumbs)
  return ids
}

/** Link `.xmp` sidecars: `name.xmp` belongs to the RAW when RAW+JPEG share a stem; `name.ext.xmp` to that exact file. */
function linkSidecars(sidecars: FoundFile[], scanId: number): void {
  if (!sidecars.length) return
  const byFolder = new Map<number, FoundFile[]>()
  for (const s of sidecars) byFolder.set(s.folderId, [...(byFolder.get(s.folderId) ?? []), s])
  for (const [folderId, list] of byFolder) {
    const prim = core.sql
      .q(`SELECT name, photo_id, ext FROM files WHERE folder_id = ? AND role = 'primary' AND photo_id IS NOT NULL`)
      .all(folderId) as { name: string; photo_id: number; ext: string }[]
    const byName = new Map(prim.map((p) => [p.name.toLowerCase(), p]))
    const byStem = new Map<string, { name: string; photo_id: number; ext: string }>()
    for (const p of prim) {
      const k = stemOf(p.name).toLowerCase()
      const cur = byStem.get(k)
      if (!cur || mediaTypeOf(p.ext) === 'raw') byStem.set(k, p)
    }
    const up = core.sql.q(
      `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, status, seen_scan_id)
       VALUES (?,?, 'sidecar_xmp', ?,?, 'xmp', ?,?,?,?, 'present', ?)
       ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, size = excluded.size, mtime_ms = excluded.mtime_ms,
         status = 'present', seen_scan_id = excluded.seen_scan_id`
    )
    const changedPhotos: number[] = []
    core.sql.tx(() => {
      for (const s of list) {
        const stem = stemOf(s.name).toLowerCase()
        const owner = byName.get(stem) ?? byStem.get(stem)
        const prev = core.sql.q('SELECT mtime_ms FROM files WHERE folder_id = ? AND name = ?').get(folderId, s.name) as { mtime_ms: number } | undefined
        up.run(folderId, owner?.photo_id ?? null, s.name, s.name.toLowerCase(), s.size, s.mtimeMs, s.ctimeMs, s.inode, scanId)
        if (owner && prev && prev.mtime_ms !== s.mtimeMs) changedPhotos.push(owner.photo_id)
      }
    })
    // A sidecar edited by another app → re-import metadata.
    if (changedPhotos.length) void core.hooks.emit('photos.added', { ids: changedPhotos })
  }
}
