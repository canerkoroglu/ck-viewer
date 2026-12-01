import { lstat } from 'node:fs/promises'
import { dirname, join, basename } from 'node:path'
import type { WriteTags } from 'exiftool-vendored'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { insideLibraryBundle } from '../protected'
import { dequeue, enqueue, registerTask } from '../scheduler'
import { locateMany, type PhotoLocator } from '../photos'
import { setting } from '../settings'
import { log } from '../../node/log'
import type { MetadataRecord } from '../../media/metadata'
import { OWNED_FIELDS } from '@shared/xmp-owned'
import { OWNED_XMP_KEYS, buildXmpTags, sidecarNameFor } from './sidecar'
import { notifyChanged } from '../tasks/media-tasks'
import { loadXmpState } from './state'
import { clearAllConflicts, markRelabel, mergeState, ownedFromCatalog, ownedFromFile, reconcile, saveBases, saveSources, setRegionsWritten } from './owned'

/**
 * XMP sidecar sync (RATE-07, ADR-011): task `xmp` writes our fields into `name.xmp` / `name.ext.xmp`
 * for photos with `xmp_synced_rev < user_rev`. Merge semantics: only the tags we own are written,
 * everything else in an existing sidecar is preserved. Originals are never written.
 * Owned fields go through the three-way merge in ./owned.ts (META-06): the sidecar is re-read right before the
 * write and a field another app changed since CK last read/wrote it is never overwritten.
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
  const ids = core.sql.col(
    `SELECT p.id FROM photos p
     JOIN files f ON f.photo_id = p.id AND f.role = 'primary' AND f.status = 'present'
     JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id
     WHERE p.xmp_synced_rev < p.user_rev AND r.status = 'online' AND r.read_only = 0 AND coalesce(r.write_policy, ?) = 'sidecar'
       AND NOT EXISTS (SELECT 1 FROM processing_state s WHERE s.task = ? AND s.photo_id = p.id AND s.status IN ('pending','failed'))
     LIMIT 20000`,
    setting('metadata.writePolicy'),
    XMP_TASK
  )
  if (ids.length) enqueue(XMP_TASK, ids, true)
}

interface RootRow {
  write_policy: string | null
  read_only: number
  status: string
}

interface Existing {
  /** Flattened raw tags (journal before-values). */
  raw: Record<string, unknown>
  record: MetadataRecord
}

async function existingSidecar(path: string): Promise<Existing | null> {
  try {
    await lstat(path)
  } catch {
    // (a) no sidecar yet (ENOENT): it will be created, and the journal records a `sidecar_create`.
    return null
  }
  const [r] = await core.media.call<(MetadataRecord | { error: string })[]>('metadata', { items: [{ path, sidecar: null }] })
  // Never write over a sidecar we cannot read: its values could not be protected (META-06).
  if (!r || 'error' in r) throw new Error(`Sidecar unreadable: ${r && 'error' in r ? r.error : 'no result'}`)
  return { raw: r.raw, record: r }
}

/** The sidecar is byte-for-byte the version CK last wrote or scanned (same size and mtime as its files row). */
async function sidecarSeen(folderId: number, path: string): Promise<boolean> {
  const row = core.sql.get<{ size: number; mtime_ms: number }>(
    `SELECT size, mtime_ms FROM files WHERE folder_id = ? AND name = ? AND role = 'sidecar_xmp' AND status = 'present'`,
    folderId,
    basename(path)
  )
  if (!row) return false
  const st = await lstat(path, { bigint: true })
  return Number(st.size) === row.size && Number(st.mtimeNs / 1000000n) === row.mtime_ms
}

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v))
const KEY_FIELD = new Map<string, string>(OWNED_FIELDS.flatMap((f) => OWNED_XMP_KEYS[f].map((k) => [k, f] as [string, string])))

/** Write one photo's sidecar. Returns false when the photo must stay pending (offline / read-only). */
async function syncOne(l: PhotoLocator, batchId: number): Promise<boolean> {
  const root = core.sql.get<RootRow>('SELECT write_policy, read_only, status FROM roots WHERE id = ?', l.rootId)
  if (!root || (root.write_policy ?? setting('metadata.writePolicy')) !== 'sidecar') return true
  // Never inside a Photos/Aperture library bundle: the catalog keeps the metadata, nothing stays pending.
  if (insideLibraryBundle(l.path)) return true
  if (root.status !== 'online' || root.read_only || l.fileStatus !== 'present') return false
  const loaded = loadXmpState(core.sql.db, l.photoId)
  if (!loaded || loaded.syncedRev >= loaded.userRev) return true

  const folderId = core.sql.val('SELECT folder_id FROM files WHERE id = ?', l.fileId)
  if (folderId === undefined) throw new RpcError('NOT_FOUND', t('core.xmp.fileNotFound', { id: l.fileId }))
  let path = l.sidecar
  if (!path) {
    const siblings = core.sql.col<string>(
      `SELECT name FROM files WHERE folder_id = ? AND role = 'primary' AND status = 'present' AND id <> ?`,
      folderId,
      l.fileId
    )
    path = join(dirname(l.path), sidecarNameFor(l.name, siblings, setting('metadata.sidecarNaming')))
  }
  const before = await existingSidecar(path)
  const merge = before ? reconcile(l.photoId, ownedFromFile(before.record.owned.embedded), 'write', await sidecarSeen(folderId, path)) : null
  // Adopted external values changed the catalog: build from the current state.
  const state = merge?.adopted ? (loadXmpState(core.sql.db, l.photoId)?.state ?? loaded.state) : loaded.state
  const tags: Record<string, unknown> = buildXmpTags(state, setting('metadata.labelNames'))
  if (merge) for (const f of OWNED_FIELDS) if (!merge.write.has(f)) for (const k of OWNED_XMP_KEYS[f]) delete tags[k]
  for (const c of contributors) {
    const extra = await c(l.photoId)
    if (extra) Object.assign(tags, extra)
  }
  // FACE-14: contributors clear RegionInfo with null; only regions CK wrote itself are removed.
  const regionsWritten = mergeState(l.photoId).regions
  if ('RegionInfo' in tags && tags.RegionInfo === null && !regionsWritten) delete tags.RegionInfo
  if (Object.keys(tags).length) await core.media.call('writeSidecar', { path, tags })
  const name = basename(path)
  const st = await lstat(path, { bigint: true })
  const now = Date.now()
  core.sql.tx(() => {
    if (merge) saveBases(l.photoId, merge.fileBase, merge.catBase)
    else {
      const cat = ownedFromCatalog(l.photoId)
      saveBases(l.photoId, cat, cat)
    }
    if ('RegionInfo' in tags) setRegionsWritten(l.photoId, tags.RegionInfo !== null)
    core.sql
      .q(
        `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, ctime_ms, inode, status, seen_scan_id)
         VALUES (?,?, 'sidecar_xmp', ?,?, 'xmp', ?,?,?,?, 'present', ?)
         ON CONFLICT(folder_id, name) DO UPDATE SET photo_id = excluded.photo_id, role = 'sidecar_xmp', size = excluded.size,
           mtime_ms = excluded.mtime_ms, ctime_ms = excluded.ctime_ms, inode = excluded.inode, status = 'present', missing_since = NULL`
      )
      .run(folderId, l.photoId, name, name.toLowerCase(), Number(st.size), Number(st.mtimeNs / 1000000n), Number(st.ctimeNs / 1000000n), st.ino.toString(), now)
    if (before === null) {
      core.sql
        .q(`INSERT INTO file_ops_journal(batch_id, op, file_id, from_path, to_path, status, applied_at) VALUES (?, 'sidecar_create', ?, ?, NULL, 'applied', ?)`)
        .run(batchId, l.fileId, path, now)
    }
    const jr = core.sql.q(
      `INSERT INTO metadata_journal(batch_id, photo_id, target, target_path, field, before_val, after_val, applied_at) VALUES (?,?, 'sidecar', ?,?,?,?,?)`
    )
    // A changed owned field journals all of its tags, so a revert can restore the field as a whole (META-05).
    const changed = new Set<string>()
    for (const [key, value] of Object.entries(tags)) {
      if (json(value) !== json(before?.raw[key.slice(key.indexOf(':') + 1)])) changed.add(KEY_FIELD.get(key) ?? key)
    }
    for (const [key, value] of Object.entries(tags)) {
      if (!changed.has(KEY_FIELD.get(key) ?? key)) continue
      jr.run(batchId, l.photoId, path, key, json(before?.raw[key.slice(key.indexOf(':') + 1)]), json(value), now)
    }
    core.sql.q('UPDATE photos SET xmp_synced_rev = ? WHERE id = ? AND xmp_synced_rev < ?').run(loaded.userRev, l.photoId, loaded.userRev)
  })
  return true
}

export function registerXmpTask(): void {
  registerTask({
    name: XMP_TASK,
    version: XMP_VERSION,
    get label() {
      return t('core.jobs.writingXmp')
    },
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
  core.hooks.on('settings.changed', ({ key, value, prev }) => {
    if (key === 'metadata.writePolicy') {
      if (sidecarEnabled()) requeueDirty()
      else dequeue(XMP_TASK)
    } else if (key === 'metadata.labelNames') markXmpDirty(markRelabel(prev as Record<string, string>))
    // FACE-14: region export turned off → remove the regions CK wrote.
    else if (key === 'faces.writeXmpRegions' && value === false) markXmpDirty(core.sql.col('SELECT photo_id FROM xmp_state WHERE regions = 1'))
  })
  core.hooks.on('metadata.written', ({ photoId, record }) => onMetadataRead(photoId, record))
  // Photos left dirty by an earlier session (their work rows may already be 'done').
  setTimeout(requeueDirty, 5000).unref?.()
}

/** After a metadata read: remember per-source values (META-02) and merge external sidecar edits (META-06). */
export function onMetadataRead(photoId: number, record: MetadataRecord): void {
  const side = record.owned.sidecar ? ownedFromFile(record.owned.sidecar) : null
  const merged = core.sql.tx(() => {
    saveSources(photoId, ownedFromFile(record.owned.embedded), side)
    if (!side) {
      // No sidecar (any more): the next write creates one from the catalog; nothing to conflict with.
      saveBases(photoId, null, null)
      clearAllConflicts(photoId)
      return null
    }
    const r = reconcile(photoId, side, 'read')
    if (r) saveBases(photoId, r.fileBase, r.catBase)
    return r
  })
  if (merged?.adopted) {
    notifyChanged([photoId])
    core.emit('query.invalidated', { reason: 'edit' })
  }
}
