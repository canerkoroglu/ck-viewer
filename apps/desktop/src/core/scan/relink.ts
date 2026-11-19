import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { extOf, mediaTypeOf } from '@shared/formats'
import type { LocateFileDTO, MissingSelectionDTO } from '@shared/contract'
import type { MediaType } from '@shared/types'
import { core } from '../ctx'
import { nameKey } from '../util'
import { scanRoot } from '../scanner'
import { absorbPhoto } from './merge'
import { currentFilter } from './patterns'
import { fingerprint, statFiles } from './walk'
import { folderIdAt, refreshPhotoCounts } from './queries'
import type { FoundFile } from './plan'

/**
 * Missing files (LIB-07): which photos of a selection lost their original, and per-photo "Locate File…" re-linking
 * of the catalog entry to a file the user picked (fingerprint check; mismatches and occupied paths need a confirm).
 */

interface MissingRow {
  id: number
  photo_id: number
  name: string
  rel_path: string
  root_id: number
  root_path: string
  size: number
  quick_hash: Buffer | null
}

const MISSING_SQL = `SELECT f.id, f.photo_id, f.name, d.rel_path, d.root_id, r.current_path AS root_path, f.size, f.quick_hash
  FROM files f JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id
  WHERE f.role = 'primary' AND f.status = 'missing'`

const pathOf = (r: { root_path: string; rel_path: string; name: string }): string => join(r.root_path, r.rel_path, r.name)

/** Missing photos among `ids`; `focus` (the focused photo when it is missing, else the first) names the Locate target. */
export function missingAmong(ids: number[], focusId: number | null): MissingSelectionDTO {
  if (!ids.length) return { ids: [], focus: null }
  const rows = core.sql.all<MissingRow>(`${MISSING_SQL} AND f.photo_id IN (SELECT value FROM json_each(?)) ORDER BY f.photo_id`, JSON.stringify(ids))
  const unique = [...new Map(rows.map((r) => [r.photo_id, r])).values()]
  const f = unique.find((r) => r.photo_id === focusId) ?? unique[0]
  return { ids: unique.map((r) => r.photo_id), focus: f ? { id: f.photo_id, name: f.name, path: pathOf(f) } : null }
}

interface Occupant {
  id: number
  photo_id: number | null
  role: string
  name: string
}

interface RelinkPlan {
  file: MissingRow
  rootId: number
  found: FoundFile
  mediaType: MediaType
  quickHash: Buffer
  mismatch: boolean
  occupant: Occupant | undefined
}

interface RootRow {
  id: number
  current_path: string
}

const pending = new Map<string, { photoId: number; path: string; at: number }>()
const CONFIRM_TTL = 5 * 60_000

/** The library folder containing `path` and the folder path relative to it, or a user-facing error. */
function placeInLibrary(path: string): { root: RootRow; rel: string } {
  const root = core.sql
    .all<RootRow>(`SELECT id, current_path FROM roots WHERE status <> 'removed'`)
    .filter((r) => path.startsWith(r.current_path + '/'))
    .sort((a, b) => b.current_path.length - a.current_path.length)[0]
  if (!root) throw new RpcError('VALIDATION', 'That file is outside your library folders. Add its folder to the library first, or choose a file inside it.')
  const dir = dirname(path.slice(root.current_path.length + 1))
  const rel = dir === '.' ? '' : dir
  const filter = currentFilter()
  const segs = rel ? rel.split('/') : []
  const excluded =
    segs.some((_, i) => !filter.walkDir(segs.slice(0, i + 1).join('/'))) || !filter.takeFile(rel ? `${rel}/${basename(path)}` : basename(path), false)
  if (excluded) throw new RpcError('VALIDATION', 'That file is skipped by the include/exclude patterns in Settings › Library.')
  return { root, rel }
}

/** Catalog folder id for `rel`, scanning the deepest catalogued ancestor first when the folder is new to the catalog. */
async function ensureFolder(rootId: number, rel: string): Promise<number> {
  const known = folderIdAt(rootId, rel)
  if (known !== undefined) return known
  const segs = rel.split('/')
  let anc = ''
  for (let i = segs.length - 1; i > 0; i--) {
    const cand = segs.slice(0, i).join('/')
    if (folderIdAt(rootId, cand) !== undefined) {
      anc = cand
      break
    }
  }
  await scanRoot(rootId, { folders: [anc] })
  const id = folderIdAt(rootId, rel)
  if (id === undefined) throw new RpcError('UNAVAILABLE', 'The folder of that file could not be catalogued')
  return id
}

async function planRelink(photoId: number, path: string): Promise<RelinkPlan | 'done'> {
  const file = core.sql.get<MissingRow>(`${MISSING_SQL} AND f.photo_id = ? LIMIT 1`, photoId)
  if (!file) throw new RpcError('VALIDATION', 'The original of this photo is not missing')
  const s = await stat(path).catch(() => null) // vanished since the dialog: reported below
  if (!s?.isFile()) throw new RpcError('VALIDATION', 'Not a file')
  const name = basename(path)
  const mediaType = mediaTypeOf(extOf(name))
  if (!mediaType) throw new RpcError('VALIDATION', 'Not a supported photo or video file')
  const { root, rel } = placeInLibrary(path)
  const folderId = await ensureFolder(root.id, rel)
  // The folder scan may have recognised the file as this photo's original by itself (unique fingerprint).
  if (core.sql.val(`SELECT 1 FROM files WHERE id = ? AND folder_id = ? AND name = ? AND status = 'present'`, file.id, folderId, name) !== undefined)
    return 'done'
  const [found] = await statFiles(dirname(path), folderId, rel, [name])
  if (!found) throw new RpcError('VALIDATION', 'Not a file')
  const { quickHash } = await fingerprint(path, found.size, false, false)
  const mismatch = !(file.quick_hash && found.size === file.size && quickHash.equals(file.quick_hash))
  const occupant = core.sql.get<Occupant>('SELECT id, photo_id, role, name FROM files WHERE folder_id = ? AND name = ? AND id <> ?', folderId, name, file.id)
  return { file, rootId: root.id, found, mediaType, quickHash, mismatch, occupant }
}

async function applyRelink(plan: RelinkPlan): Promise<void> {
  const { file, found, occupant } = plan
  const photoId = file.photo_id
  const removed = core.sql.tx((): number | null => {
    let dropped: number | null = null
    if (occupant) {
      core.sql.q('DELETE FROM files WHERE id = ?').run(occupant.id)
      // The picked file was catalogued as a photo of its own: that duplicate entry gives way to the located photo,
      // after handing over its albums, tags, faces and edits (the located photo's own values win).
      const other = occupant.photo_id
      if (occupant.role === 'primary' && other && other !== photoId) {
        absorbPhoto(photoId, other)
        core.sql.q('UPDATE files SET photo_id = ? WHERE photo_id = ?').run(photoId, other)
        core.sql.q('DELETE FROM photos WHERE id = ?').run(other)
        dropped = other
      }
    }
    core.sql
      .q(
        `UPDATE files SET folder_id = ?, name = ?, name_fold = ?, ext = ?, size = ?, mtime_ms = ?, ctime_ms = ?, inode = ?, quick_hash = ?,
           content_hash = CASE WHEN ? THEN NULL ELSE content_hash END, status = 'present', missing_since = NULL, seen_scan_id = ? WHERE id = ?`
      )
      .run(
        found.folderId,
        found.name,
        nameKey(found.name),
        found.ext,
        found.size,
        found.mtimeMs,
        found.ctimeMs,
        found.inode,
        plan.quickHash,
        plan.mismatch ? 1 : 0,
        Date.now(),
        file.id
      )
    if (plan.mismatch)
      core.sql.q('UPDATE photos SET format = ?, media_type = ?, thumb_rev = 0, updated_at = ? WHERE id = ?').run(found.ext, plan.mediaType, Date.now(), photoId)
    return dropped
  })
  if (removed !== null) {
    core.thumbs.db.prepare('DELETE FROM thumbnails WHERE photo_id = ?').run(removed)
    await core.hooks.emit('photos.removed', { ids: [removed] })
  }
  refreshPhotoCounts(plan.rootId)
  if (file.root_id !== plan.rootId) refreshPhotoCounts(file.root_id)
  // Different content: re-derive metadata, thumbnails, hashes and faces from the new file.
  if (plan.mismatch) await core.hooks.emit('photos.added', { ids: [photoId] })
  core.emit('query.invalidated', { reason: 'relink' })
  core.emit('library.changed', {})
}

/** "Locate File…": re-link at once when the fingerprint matches and the path is free; otherwise ask for a confirm. */
export async function locateFile(photoId: number, path: string): Promise<LocateFileDTO> {
  const plan = await planRelink(photoId, path)
  if (plan === 'done') return { status: 'relinked' }
  if (!plan.mismatch && !plan.occupant) {
    await applyRelink(plan)
    return { status: 'relinked' }
  }
  const now = Date.now()
  for (const [k, v] of pending) if (now - v.at > CONFIRM_TTL) pending.delete(k)
  const confirm = randomUUID()
  pending.set(confirm, { photoId, path, at: now })
  const occ = plan.occupant
  return {
    status: 'confirm',
    confirm,
    mismatch: plan.mismatch,
    replaces: occ?.role === 'primary' && occ.photo_id && occ.photo_id !== photoId ? { photoId: occ.photo_id, name: occ.name } : null
  }
}

/** Second step after the user confirmed a mismatching or occupied pick (re-validated: the disk may have changed). */
export async function confirmLocate(confirm: string): Promise<LocateFileDTO> {
  const p = pending.get(confirm)
  pending.delete(confirm)
  if (!p || Date.now() - p.at > CONFIRM_TTL) throw new RpcError('NOT_FOUND', 'This request expired; choose the file again')
  const plan = await planRelink(p.photoId, p.path)
  if (plan !== 'done') await applyRelink(plan)
  return { status: 'relinked' }
}
