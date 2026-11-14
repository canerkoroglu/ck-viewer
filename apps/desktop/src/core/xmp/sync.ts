import { lstat } from 'node:fs/promises'
import { dirname, join, basename } from 'node:path'
import type { WriteTags } from 'exiftool-vendored'
import { core } from '../ctx'
import { dequeue, enqueue, registerTask } from '../scheduler'
import { locateMany, type PhotoLocator } from '../photos'
import { setting } from '../settings'
import { log } from '../../node/log'
import type { MetadataRecord } from '../../media/metadata'
import { buildXmpTags, sidecarNameFor } from './sidecar'
import { notifyChanged } from '../tasks/media-tasks'
import { loadXmpState } from './state'

/**
 * XMP sidecar sync (RATE-07, ADR-011): task `xmp` writes our fields into `name.xmp` / `name.ext.xmp`
 * for photos with `xmp_synced_rev < user_rev`. Merge semantics: only the tags we own are written,
 * everything else in an existing sidecar is preserved. Originals are never written.
 */

export const XMP_TASK = 'xmp'
const XMP_VERSION = '1'

export type XmpContributor = (photoId: number) => Partial<WriteTags> | null | Promise<Partial<WriteTags> | null>
const contributors: XmpContributor[] = []

/** Other features (e.g. face regions) add their own tags to the same sidecar write. */
export function registerXmpContributor(fn: XmpContributor): void {
  contributors.push(fn)
}

/** True when any photo can be written to a sidecar (global policy or a per-root override). */
export function sidecarEnabled(): boolean {
  if (setting('metadata.writePolicy') === 'sidecar') return true
  return !!core.sql.q(`SELECT 1 FROM roots WHERE write_policy = 'sidecar' AND status <> 'removed' LIMIT 1`).get()
}

/** Mark photos as needing a sidecar write without counting it as a user edit. */
export function markXmpDirty(ids: number[]): void {
  if (!ids.length) return
  core.sql.q(`UPDATE photos SET xmp_synced_rev = min(xmp_synced_rev, user_rev - 1) WHERE id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(ids))
  enqueue(XMP_TASK, ids, true)
}

/** Re-queue dirty photos whose root is writable now (after offline periods, restarts, policy changes). */
export function requeueDirty(): void {
  if (!sidecarEnabled()) return
  const ids = (
    core.sql
      .q(
        `SELECT p.id FROM photos p
         JOIN files f ON f.photo_id = p.id AND f.role = 'primary' AND f.status = 'present'
         JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id
         WHERE p.xmp_synced_rev < p.user_rev AND r.status = 'online' AND r.read_only = 0 AND coalesce(r.write_policy, ?) = 'sidecar'
           AND NOT EXISTS (SELECT 1 FROM processing_state s WHERE s.task = ? AND s.photo_id = p.id AND s.status IN ('pending','failed'))
         LIMIT 20000`
      )
      .all(setting('metadata.writePolicy'), XMP_TASK) as { id: number }[]
  ).map((r) => r.id)
  if (ids.length) enqueue(XMP_TASK, ids, true)
}

interface RootRow {
  write_policy: string | null
  read_only: number
  status: string
}

async function existingRaw(path: string): Promise<Record<string, unknown> | null> {
  try {
    await lstat(path)
  } catch {
    return null
  }
  const [r] = await core.media.call<(MetadataRecord | { error: string })[]>('metadata', { items: [{ path, sidecar: null }] })
  return r && !('error' in r) ? r.raw : {}
}

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v))

/** Write one photo's sidecar. Returns false when the photo must stay pending (offline / read-only). */
async function syncOne(l: PhotoLocator, batchId: number): Promise<boolean> {
  const root = core.sql.q('SELECT write_policy, read_only, status FROM roots WHERE id = ?').get(l.rootId) as RootRow | undefined
  if (!root || (root.write_policy ?? setting('metadata.writePolicy')) !== 'sidecar') return true
  if (root.status !== 'online' || root.read_only || l.fileStatus !== 'present') return false
  const loaded = loadXmpState(core.sql.db, l.photoId)
  if (!loaded || loaded.syncedRev >= loaded.userRev) return true

  const tags: Record<string, unknown> = buildXmpTags(loaded.state)
  for (const c of contributors) {
    const extra = await c(l.photoId)
    if (extra) Object.assign(tags, extra)
  }
  const file = core.sql.q('SELECT folder_id FROM files WHERE id = ?').get(l.fileId) as { folder_id: number }
  let path = l.sidecar
  if (!path) {
    const siblings = (
      core.sql.q(`SELECT name FROM files WHERE folder_id = ? AND role = 'primary' AND status = 'present' AND id <> ?`).all(file.folder_id, l.fileId) as {
        name: string
      }[]
    ).map((r) => r.name)
    path = join(dirname(l.path), sidecarNameFor(l.name, siblings, setting('metadata.sidecarNaming')))
  }
  const before = await existingRaw(path)
  await core.media.call('writeSidecar', { path, tags })
  const st = await lstat(path, { bigint: true })
  const name = basename(path)
  const now = Date.now()
  core.sql.tx(() => {
    core.sql
      .q(
        `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, status, seen_scan_id)
         VALUES (?,?, 'sidecar_xmp', ?,?, 'xmp', ?,?,?,?, 'present', ?)
         ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, role = 'sidecar_xmp', size = excluded.size,
           mtime_ms = excluded.mtime_ms, ctime_ms = excluded.ctime_ms, inode = excluded.inode, status = 'present', missing_since = NULL`
      )
      .run(
        file.folder_id,
        l.photoId,
        name,
        name.toLowerCase(),
        Number(st.size),
        Number(st.mtimeNs / 1000000n),
        Number(st.ctimeNs / 1000000n),
        st.ino.toString(),
        now
      )
    if (before === null) {
      core.sql
        .q(`INSERT INTO file_ops_journal(batch_id, op, file_id, from_path, to_path, status, applied_at) VALUES (?, 'sidecar_create', ?, ?, NULL, 'applied', ?)`)
        .run(batchId, l.fileId, path, now)
    }
    const jr = core.sql.q(
      `INSERT INTO metadata_journal(batch_id, photo_id, target, target_path, field, before_val, after_val, applied_at) VALUES (?,?, 'sidecar', ?,?,?,?,?)`
    )
    for (const [key, value] of Object.entries(tags)) {
      const field = key.slice(key.indexOf(':') + 1)
      const b = json(before?.[field])
      const a = json(value)
      if (a !== b) jr.run(batchId, l.photoId, path, key, b, a, now)
    }
    core.sql.q('UPDATE photos SET xmp_synced_rev = ? WHERE id = ? AND xmp_synced_rev < ?').run(loaded.userRev, l.photoId, loaded.userRev)
  })
  return true
}

export function registerXmpTask(): void {
  registerTask({
    name: XMP_TASK,
    version: XMP_VERSION,
    label: 'Writing XMP sidecars',
    resource: 'exif',
    priority: 40,
    batch: 16,
    enabled: sidecarEnabled,
    scopeSql: 'p.xmp_synced_rev < p.user_rev',
    async run(ids) {
      const errors = new Map<number, string | null>()
      const batchId = Date.now()
      let wrote = 0
      for (const l of locateMany(ids)) {
        try {
          if (await syncOne(l, batchId)) wrote++
        } catch (err) {
          errors.set(l.photoId, err instanceof Error ? err.message : String(err))
          log.warn('xmp sync failed', { photoId: l.photoId, err: String(err) })
        }
      }
      if (wrote) notifyChanged(ids)
      return errors
    }
  })
  core.hooks.on('photos.userChanged', ({ ids }) => enqueue(XMP_TASK, ids, true))
  core.hooks.on('idle.tick', requeueDirty)
  core.hooks.on('settings.changed', ({ key }) => {
    if (key !== 'metadata.writePolicy') return
    if (sidecarEnabled()) requeueDirty()
    else dequeue(XMP_TASK)
  })
  // Photos left dirty by an earlier session (their work rows may already be 'done').
  setTimeout(requeueDirty, 5000).unref?.()
}
