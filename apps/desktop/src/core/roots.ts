import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { t } from '@shared/i18n'
import { core } from './ctx'
import { insideLibraryBundle } from './protected'
import { scanRoot, scanSettled } from './scanner'
import { holdRoots, unwatchRoot, watchRoot } from './watcher'
import { log } from '../node/log'
import { isInside, joinRel, mountForUuid, readMountTable, relInside, relPosix, volumeForPath, type MountEntry, type VolumeInfo } from '../node/volumes'

/**
 * Where library folders are (LIB-06 + portable catalogs). Besides `roots.current_path`, each root remembers
 * - its disk: `volume_id` → `volumes.fs_uuid` and `vol_rel_path` (path on that disk), and
 * - `catalog_rel_path`: its path relative to the catalog folder when a movable catalog (`.ckcatalog`) sits on the
 *   same disk (e.g. `../Photos` for a catalog next to its photos on an external drive).
 * When `current_path` is gone (the disk mounted at another path, or the catalog was opened on another Mac), the
 * candidates are tried in that order: catalog-relative, then the disk's current mount point + `vol_rel_path`. A
 * candidate is accepted only if it is a folder that doesn't overlap another root and still holds most of a sample of
 * the root's files; the root is then relocated exactly like Library › Locate… does (library.relocateRoot).
 */

export interface PortableRootRow {
  current_path: string
  vol_rel_path: string | null
  catalog_rel_path: string | null
  fs_uuid: string | null
}

/** Candidate locations for a root that is not at `current_path` (pure; `mountOfVolume` = where its disk is now). */
export function portableCandidates(r: PortableRootRow, ctx: { catalogRoot: string | null; mountOfVolume: string | null }): string[] {
  const out: string[] = []
  if (r.catalog_rel_path !== null && ctx.catalogRoot) out.push(joinRel(ctx.catalogRoot, r.catalog_rel_path))
  if (r.vol_rel_path !== null && r.fs_uuid && ctx.mountOfVolume) out.push(joinRel(ctx.mountOfVolume, r.vol_rel_path))
  return [...new Set(out)].filter((p) => p !== r.current_path)
}

/** Same disk: equal file-system UUIDs, else (no UUID, e.g. other systems) the same mount point. */
export const sameVolume = (a: VolumeInfo, b: VolumeInfo): boolean => (a.uuid && b.uuid ? a.uuid === b.uuid : a.mountPoint === b.mountPoint)

/**
 * Location record for a root at `path` (pure): the volume row to upsert (when the disk has a UUID), the path on that
 * disk, and the catalog-relative path (movable catalog on the same disk only).
 */
export function locationRecord(
  path: string,
  vol: VolumeInfo,
  catalog: { root: string; vol: VolumeInfo | null } | null
): { volRelPath: string | null; catalogRelPath: string | null } {
  const volRelPath = vol.uuid ? relInside(vol.mountPoint, path) : null
  const catalogRelPath = catalog?.vol && sameVolume(catalog.vol, vol) ? relPosix(catalog.root, path) : null
  return { volRelPath, catalogRelPath }
}

const PROBE_TIMEOUT_MS = 5_000

/** A folder, answered within PROBE_TIMEOUT_MS (a hung network mount counts as absent). */
async function isDir(path: string): Promise<boolean> {
  const timeout = Promise.withResolvers<false>()
  const timer = setTimeout(() => timeout.resolve(false), PROBE_TIMEOUT_MS)
  try {
    return await Promise.race([
      stat(path).then(
        (s) => s.isDirectory(),
        () => false
      ),
      timeout.promise
    ])
  } finally {
    clearTimeout(timer)
  }
}

let mounts: { at: number; table: Promise<MountEntry[]> } | null = null
/** Mount table, shared by the checks of one pass (10 s). */
function mountTable(): Promise<MountEntry[]> {
  if (!mounts || Date.now() - mounts.at > 10_000) mounts = { at: Date.now(), table: readMountTable() }
  return mounts.table
}

let catalogVol: Promise<VolumeInfo | null> | null = null
/** Volume of the open catalog folder (a movable catalog only; it doesn't move while open). */
function catalogVolume(): Promise<VolumeInfo | null> {
  const root = core.env.catalogRoot
  if (!root) return Promise.resolve(null)
  catalogVol ??= volumeForPath(root).catch(() => null)
  return catalogVol
}

/** Records the disk (and the catalog-relative path) of a root that is online at `path`. Unknown volume: unchanged. */
export async function recordRootVolume(rootId: number, path: string): Promise<void> {
  const vol = await volumeForPath(path, await mountTable())
  if (!vol) return
  const root = core.env.catalogRoot ?? null
  const rec = locationRecord(path, vol, root ? { root, vol: await catalogVolume() } : null)
  const now = Date.now()
  core.sql.tx(() => {
    let volumeId: number | null = null
    if (vol.uuid) {
      core.sql
        .q(
          `INSERT INTO volumes(fs_uuid, label, kind, last_mount, last_seen_at) VALUES (?,?,?,?,?)
           ON CONFLICT(fs_uuid) WHERE fs_uuid IS NOT NULL DO UPDATE SET label = excluded.label, kind = excluded.kind,
             last_mount = excluded.last_mount, last_seen_at = excluded.last_seen_at`
        )
        .run(vol.uuid, vol.label, vol.kind, vol.mountPoint, now)
      volumeId = core.sql.val<number>('SELECT id FROM volumes WHERE fs_uuid = ?', vol.uuid) ?? null
    }
    // Only while the root is still at `path` (it may have been relocated meanwhile).
    core.sql
      .q('UPDATE roots SET volume_id = ?, vol_rel_path = ?, catalog_rel_path = ? WHERE id = ? AND current_path = ?')
      .run(volumeId, rec.volRelPath, rec.catalogRelPath, rootId, path)
  })
}

const recordLater = (rootId: number, path: string) =>
  void recordRootVolume(rootId, path).catch((err: unknown) => log.warn('volume record failed', { rootId, err: String(err) }))

/** Another root equal to, inside, or containing `path`. */
function overlapsOtherRoot(path: string, exceptId: number): boolean {
  return core.sql
    .all<{ current_path: string }>(`SELECT current_path FROM roots WHERE status <> 'removed' AND id <> ?`, exceptId)
    .some((o) => isInside(o.current_path, path) || isInside(path, o.current_path))
}

/** Share of a sample of the root's present files that exist under `candidate` (1 when the root has no files yet). */
async function sampleMatch(rootId: number, candidate: string): Promise<number> {
  const rows = core.sql.all<{ rel_path: string; name: string }>(
    `SELECT d.rel_path, f.name FROM files f JOIN folders d ON d.id = f.folder_id
     WHERE d.root_id = ? AND f.status = 'present' ORDER BY random() LIMIT 16`,
    rootId
  )
  if (!rows.length) return 1
  let found = 0
  for (const r of rows) {
    const s = await stat(joinRel(candidate, r.rel_path ? `${r.rel_path}/${r.name}` : r.name)).catch(() => null)
    if (s?.isFile()) found++
  }
  return found / rows.length
}

/** Moves a root to `path`: settles scans, updates the row, rescans and re-watches (library.relocateRoot and auto-resolve). */
export async function relocateRootTo(id: number, path: string): Promise<void> {
  const release = holdRoots([id])
  try {
    await unwatchRoot(id)
    await scanSettled(id)
    core.sql.q(`UPDATE roots SET current_path = ?, status = 'online' WHERE id = ?`).run(path, id)
    // Inside an Apple Photos / Aperture library bundle: never written to (core/protected.ts).
    if (insideLibraryBundle(path)) core.sql.q(`UPDATE roots SET read_only = 1, write_policy = 'catalog' WHERE id = ?`).run(id)
    void scanRoot(id).catch((err) => log.error('scan failed', err))
    if (core.sql.val('SELECT watch FROM roots WHERE id = ?', id)) void watchRoot(id, path)
  } finally {
    release()
  }
  recordLater(id, path)
  core.emit('library.changed', {})
}

interface ResolveRow extends PortableRootRow {
  id: number
  display_name: string
}

/**
 * A root whose folder is gone: looks for it where its disk / the catalog say it should be now and relocates it there.
 * Returns the new path, or null when it wasn't found (it stays offline until the next check or a manual Locate…).
 */
export async function tryResolveMoved(id: number): Promise<string | null> {
  const r = core.sql.get<ResolveRow>(
    `SELECT r.id, r.current_path, r.display_name, r.vol_rel_path, r.catalog_rel_path, v.fs_uuid FROM roots r
     LEFT JOIN volumes v ON v.id = r.volume_id WHERE r.id = ? AND r.status IN ('online', 'offline')`,
    id
  )
  const catalogRoot = core.env.catalogRoot ?? null
  if (!r || ((r.catalog_rel_path === null || !catalogRoot) && (r.vol_rel_path === null || !r.fs_uuid))) return null
  const mountOfVolume = r.fs_uuid && r.vol_rel_path !== null ? await mountForUuid(r.fs_uuid, await mountTable()).catch(() => null) : null
  for (const candidate of portableCandidates(r, { catalogRoot, mountOfVolume })) {
    if (!(await isDir(candidate)) || overlapsOtherRoot(candidate, id)) continue
    const match = await sampleMatch(id, candidate)
    if (match < 0.5) {
      log.info('moved library folder candidate rejected (files differ)', { rootId: id, match })
      continue
    }
    // The row may have changed while we probed (removed, relocated by the user).
    if (core.sql.val<string>(`SELECT current_path FROM roots WHERE id = ? AND status IN ('online', 'offline')`, id) !== r.current_path) return null
    log.info('library folder found at a new location', { rootId: id })
    await relocateRootTo(id, candidate)
    core.emit('toast', { message: t('core.library.rootFound', { name: r.display_name || basename(candidate), path: candidate }), kind: 'info' })
    return candidate
  }
  return null
}

/**
 * Startup reconciliation (LIB-04): roots whose folder moved are resolved first (portable catalogs on another Mac or
 * at another mount point), the disk of every reachable root is recorded, then every root is rescanned.
 */
export async function reconcileRootsAtStartup(): Promise<void> {
  const relocated = new Set<number>()
  for (const r of core.sql.all<{ id: number; current_path: string }>(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)) {
    try {
      if (await isDir(r.current_path)) await recordRootVolume(r.id, r.current_path)
      else if (await tryResolveMoved(r.id)) relocated.add(r.id)
    } catch (err) {
      log.warn('root location check failed', { rootId: r.id, err: String(err) })
    }
  }
  for (const id of core.sql.col<number>(`SELECT id FROM roots WHERE status <> 'removed'`))
    if (!relocated.has(id)) void scanRoot(id).catch((err) => log.warn('startup scan failed', String(err)))
}

export { recordLater as recordRootVolumeLater }
