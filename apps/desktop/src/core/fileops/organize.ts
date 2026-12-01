import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { FileOpResultDTO, OrganizeItemDTO, OrganizeOptions, OrganizePreviewDTO, OrganizeScope } from '@shared/contract/fileops'
import { core } from '../ctx'
import { insideLibraryBundle } from '../protected'
import { resolveSelection } from '../query'
import { currentFilter } from '../scan/patterns'
import { chunks, nameKey, qs } from '../util'
import { afterRun, exclusive, executeMove, registerUndo, result, type MoveBatchOptions } from './batches'
import { createBatch, type FileRole, type PlannedOp } from './journal'
import { joinName, parseTemplate, renderFolders, renderStem, sidecarTarget, splitName, TemplateError, type NameContext } from './template'

/**
 * Organize into Folders (LIB-09): moves photos into template folders (`{date:YYYY}/{date:YYYY-MM-DD}`) inside a
 * library folder, optionally renaming them. RAW+JPEG partners (same folder and name stem), XMP sidecars and Live
 * Photo motion files move as one unit. Execution is a journaled 'move' batch (two-phase, crash recovery, undo).
 */

interface ItemRow {
  photo_id: number
  file_id: number
  name: string
  file_status: string
  folder_id: number
  rel_path: string
  root_id: number
  root_path: string
  root_status: string
  read_only: number
  taken_local: number | null
  camera_make: string | null
  camera_model: string | null
  rating: number
  city: string | null
}

interface CompanionRow {
  id: number
  photo_id: number
  folder_id: number
  name: string
  role: 'sidecar_xmp' | 'sidecar_other'
}

interface TargetRoot {
  id: number
  current_path: string
  display_name: string
  status: string
  read_only: number
}

const ITEM_SQL = `
  SELECT p.id AS photo_id, f.id AS file_id, f.name, f.status AS file_status, d.id AS folder_id, d.rel_path, r.id AS root_id,
         r.current_path AS root_path, r.status AS root_status, r.read_only, p.taken_local,
         m.camera_make, m.camera_model, p.rating, l.city
  FROM photos p
  JOIN files f ON f.photo_id = p.id AND f.role = 'primary'
  JOIN folders d ON d.id = f.folder_id
  JOIN roots r ON r.id = d.root_id
  LEFT JOIN photo_metadata m ON m.photo_id = p.id
  LEFT JOIN photo_location l ON l.photo_id = p.id`

/** Photo ids of an organize scope: a selection, or every catalogued photo of a folder subtree / library folder. */
export function organizeIds(scope: OrganizeScope): number[] {
  if (scope.kind === 'selection') return resolveSelection(scope.sel)
  if (scope.kind === 'root')
    return core.sql.col(
      `SELECT DISTINCT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id
       WHERE d.root_id = ? AND f.role = 'primary' AND f.status = 'present' AND f.photo_id IS NOT NULL`,
      scope.rootId
    )
  const folder = core.sql.get<{ root_id: number; rel_path: string }>('SELECT root_id, rel_path FROM folders WHERE id = ?', scope.folderId)
  if (!folder) throw new RpcError('NOT_FOUND', t('core.fileops.folderNotFound'))
  const like = `${folder.rel_path.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`
  return core.sql.col(
    `SELECT DISTINCT f.photo_id FROM files f JOIN folders d ON d.id = f.folder_id
     WHERE d.root_id = ? AND (d.rel_path = ? OR ? = '' OR d.rel_path LIKE ? ESCAPE '\\')
       AND f.role = 'primary' AND f.status = 'present' AND f.photo_id IS NOT NULL`,
    folder.root_id,
    folder.rel_path,
    folder.rel_path,
    like
  )
}

const folderAbs = (r: { root_path: string; rel_path: string }) => (r.rel_path ? join(r.root_path, r.rel_path) : r.root_path)
const stemKey = (name: string) => nameKey(splitName(name).stem)

function blockedReason(r: ItemRow): string | undefined {
  if (r.root_status !== 'online') return t('core.fileops.sourceOffline')
  if (r.read_only || insideLibraryBundle(r.root_path)) return t('core.fileops.sourceReadOnly')
  if (r.file_status !== 'present') return t('core.fileops.fileMissing')
  return undefined
}

/** Make prefixes like "Canon Canon EOS R5" read naturally (same rule as Rename Files). */
function cameraName(make: string | null, model: string | null): string | null {
  if (!model) return make
  if (make && !model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase())) return `${make.split(' ')[0]} ${model}`
  return model
}

type UnitStatus = OrganizeItemDTO['status']

interface PlannedFile {
  fileId: number
  role: FileRole
  from: string
  to: string
}

/** One photo of a unit with its sidecars/motion files. */
interface PlannedPhoto {
  row: ItemRow
  /** Moves along as the partner of a selected photo. */
  companion: boolean
  /** Sidecars and motion files next to it. */
  sidecars: number
  to: string
  /** Files to move (empty unless the unit moves). */
  files: PlannedFile[]
}

/** Photos moving together: a single photo, or RAW+JPEG partners sharing folder and stem. */
interface PlannedUnit {
  status: UnitStatus
  reason?: string
  /** Target folder relative to the target library folder ('' = its top level). */
  rel: string
  photos: PlannedPhoto[]
}

interface OrganizePlan {
  root: TargetRoot
  units: PlannedUnit[]
  /** Target folders that don't exist yet. */
  newFolders: number
}

function targetRoot(rootId: number): TargetRoot {
  const root = core.sql.get<TargetRoot>(`SELECT id, current_path, display_name, status, read_only FROM roots WHERE id = ? AND status <> 'removed'`, rootId)
  if (!root) throw new RpcError('VALIDATION', t('core.fileops.targetNotFound'))
  if (root.status !== 'online') throw new RpcError('VALIDATION', t('core.fileops.targetOffline', { name: root.display_name }))
  if (root.read_only || insideLibraryBundle(root.current_path)) throw new RpcError('VALIDATION', t('core.fileops.targetReadOnly', { name: root.display_name }))
  return root
}

function loadRows(ids: number[]): { rows: ItemRow[]; companions: Set<number>; sidecars: Map<number, CompanionRow[]> } {
  const selected: ItemRow[] = []
  for (const c of chunks(ids)) selected.push(...core.sql.db.prepare<unknown[], ItemRow>(`${ITEM_SQL} WHERE p.id IN (${qs(c.length)})`).all(...c))
  // RAW+JPEG partners: other primaries with the same stem in the folder of a selected photo.
  const wanted = new Set(selected.map((r) => `${r.folder_id}/${stemKey(r.name)}`))
  const have = new Set(selected.map((r) => r.photo_id))
  const companions = new Set<number>()
  const rows = [...selected]
  const folders = [...new Set(selected.map((r) => r.folder_id))]
  for (const c of chunks(folders)) {
    for (const r of core.sql.db.prepare<unknown[], ItemRow>(`${ITEM_SQL} WHERE f.folder_id IN (${qs(c.length)})`).all(...c)) {
      if (have.has(r.photo_id) || !wanted.has(`${r.folder_id}/${stemKey(r.name)}`)) continue
      have.add(r.photo_id)
      companions.add(r.photo_id)
      rows.push(r)
    }
  }
  const sidecars = new Map<number, CompanionRow[]>()
  const photoIds = [...have]
  for (const c of chunks(photoIds)) {
    const sc = core.sql.db
      .prepare<unknown[], CompanionRow>(
        `SELECT id, photo_id, folder_id, name, role FROM files
         WHERE role IN ('sidecar_xmp', 'sidecar_other') AND status = 'present' AND photo_id IN (${qs(c.length)}) ORDER BY id`
      )
      .all(...c)
    for (const s of sc) sidecars.set(s.photo_id, [...(sidecars.get(s.photo_id) ?? []), s])
  }
  return { rows, companions, sidecars }
}

export function planOrganize(ids: number[], opts: OrganizeOptions): OrganizePlan {
  const root = targetRoot(opts.rootId)
  const folderParts = parseTemplate(opts.template)
  const nameParts = opts.rename ? parseTemplate(opts.rename) : null
  const needsDate = [...folderParts, ...(nameParts ?? [])].some((p) => 'tok' in p && (p.tok === 'date' || p.tok === 'time'))
  const { rows, companions, sidecars } = loadRows(ids)

  // Units in capture order (then folder and name) — the order of sequence numbers in a rename template.
  const byKey = new Map<string, ItemRow[]>()
  for (const r of rows) {
    const k = `${r.folder_id}/${stemKey(r.name)}`
    byKey.set(k, [...(byKey.get(k) ?? []), r])
  }
  const groups = [...byKey.values()].map((g) => g.sort((a, b) => a.name.localeCompare(b.name)))
  const takenOf = (g: ItemRow[]) => g.find((r) => r.taken_local !== null)?.taken_local ?? null
  groups.sort(
    (a, b) =>
      (takenOf(a) ?? Infinity) - (takenOf(b) ?? Infinity) ||
      a[0].rel_path.localeCompare(b[0].rel_path) ||
      a[0].name.localeCompare(b[0].name, undefined, { numeric: true })
  )

  const filter = currentFilter()
  const occupiedCache = new Map<string, Set<string>>()
  /** Names in a target folder: on disk and in the catalog (any case), plus names this plan already handed out. */
  const occupied = (dir: string, rel: string): Set<string> => {
    let s = occupiedCache.get(dir)
    if (s) return s
    s = new Set(
      core.sql.col<string>('SELECT f.name FROM files f JOIN folders d ON d.id = f.folder_id WHERE d.root_id = ? AND d.rel_path = ?', root.id, rel).map(nameKey)
    )
    try {
      for (const n of readdirSync(dir)) s.add(nameKey(n))
    } catch {
      // Folder doesn't exist yet (created by the move) or is unreadable: catalog names only.
    }
    occupiedCache.set(dir, s)
    return s
  }
  const seqs = new Map<string, number>()
  const newDirs = new Set<string>()
  const units: PlannedUnit[] = []
  for (const g of groups) {
    const lead = g[0]
    const taken = takenOf(g)
    const ctx = (r: ItemRow, seq: number): NameContext => {
      const { stem, ext } = splitName(r.name)
      return { stem, ext, taken, camera: cameraName(r.camera_make, r.camera_model), make: r.camera_make, rating: r.rating, city: r.city, seq }
    }
    const segs = renderFolders(folderParts, ctx(lead, 1))
    const rel = segs.join('/')
    const dir = segs.length ? join(root.current_path, ...segs) : root.current_path
    const extrasOf = (r: ItemRow) => (sidecars.get(r.photo_id) ?? []).filter((s) => s.folder_id === r.folder_id)
    const photos: PlannedPhoto[] = g.map((row) => ({ row, companion: companions.has(row.photo_id), sidecars: extrasOf(row).length, to: row.name, files: [] }))
    const unit: PlannedUnit = { status: 'move', rel, photos }
    units.push(unit)
    const mark = (status: UnitStatus, reason?: string) => {
      unit.status = status
      unit.reason = reason
    }
    const blocked = g.map(blockedReason).find(Boolean)
    if (blocked) {
      mark('blocked', blocked)
      continue
    }
    if (needsDate && taken === null) {
      mark('skipped', t('core.fileops.noDate'))
      continue
    }
    if (segs.some((_, i) => !filter.walkDir(segs.slice(0, i + 1).join('/')))) {
      mark('blocked', t('core.fileops.targetExcluded'))
      continue
    }
    const seq = (seqs.get(dir) ?? 0) + 1
    const wantedStem = nameParts ? renderStem(nameParts, ctx(lead, seq)) : splitName(lead.name).stem
    /** Every target name of the unit for a stem: primaries keep their extension, sidecars follow their primary. */
    const namesFor = (stem: string) =>
      g.map((r) => {
        const to = joinName(stem, splitName(r.name).ext)
        const extras = extrasOf(r).map((s) => ({ s, to: s.role === 'sidecar_xmp' ? sidecarTarget(r.name, to, s.name) : joinName(stem, splitName(s.name).ext) }))
        return { r, to, extras }
      })
    const sameFolder = g.every((r) => folderAbs(r) === dir)
    let names = namesFor(wantedStem)
    if (sameFolder && names.every((n) => n.to === n.r.name && n.extras.every((e) => e.to === e.s.name))) {
      mark('unchanged')
      continue
    }
    const used = occupied(dir, rel)
    // Names the unit itself holds in its own folder are free for it (rename in place).
    const own = new Set(sameFolder ? names.flatMap((n) => [n.r.name, ...n.extras.map((e) => e.s.name)]).map(nameKey) : [])
    const free = (ns: typeof names) => ns.every((n) => [n.to, ...n.extras.map((e) => e.to)].every((x) => own.has(nameKey(x)) || !used.has(nameKey(x))))
    if (!free(names)) {
      const wanted = names[0].to
      if (opts.onConflict === 'skip') {
        mark('skipped', t('core.fileops.alreadyExists', { name: wanted }))
        continue
      }
      for (let n = 2; ; n++) {
        names = namesFor(`${wantedStem}-${n}`)
        if (free(names)) break
      }
      mark('resolved', t('core.fileops.alreadyExists', { name: wanted }))
    }
    seqs.set(dir, seq)
    if (!existsSync(dir)) newDirs.add(dir)
    for (const [i, n] of names.entries()) {
      const p = photos[i]
      p.to = n.to
      const from = folderAbs(n.r)
      p.files.push({ fileId: n.r.file_id, role: 'primary', from: join(from, n.r.name), to: join(dir, n.to) })
      for (const e of n.extras) p.files.push({ fileId: e.s.id, role: e.s.role, from: join(from, e.s.name), to: join(dir, e.to) })
      for (const f of p.files) used.add(nameKey(basename(f.to)))
    }
  }
  return { root, units, newFolders: newDirs.size }
}

const relOf = (r: ItemRow) => (r.rel_path ? `${r.rel_path}/${r.name}` : r.name)

export function previewOrganize(ids: number[], opts: OrganizeOptions, limit = 50): OrganizePreviewDTO {
  const out: OrganizePreviewDTO = {
    total: 0,
    move: 0,
    unchanged: 0,
    resolved: 0,
    skipped: 0,
    blocked: 0,
    companions: 0,
    files: 0,
    newFolders: 0,
    rootName: '',
    sourceRoots: [],
    items: []
  }
  const sourceRoots = new Set<number>()
  for (const c of chunks(ids))
    for (const id of core.sql.db
      .prepare<unknown[], number>(
        `SELECT DISTINCT d.root_id FROM files f JOIN folders d ON d.id = f.folder_id WHERE f.role = 'primary' AND f.photo_id IN (${qs(c.length)})`
      )
      .pluck()
      .all(...c))
      sourceRoots.add(id)
  out.sourceRoots = [...sourceRoots]
  let plan: OrganizePlan
  try {
    plan = planOrganize(ids, opts)
  } catch (e) {
    if (e instanceof TemplateError || (e instanceof RpcError && e.code === 'VALIDATION')) return { ...out, total: ids.length, error: e.message }
    throw e
  }
  out.rootName = plan.root.display_name
  out.newFolders = plan.newFolders
  const notable: OrganizeItemDTO[] = []
  for (const u of plan.units) {
    for (const p of u.photos) {
      out.total++
      out[u.status]++
      if (p.companion) out.companions++
      out.files += p.files.length
      const dto: OrganizeItemDTO = {
        photoId: p.row.photo_id,
        from: relOf(p.row),
        to: u.status === 'move' || u.status === 'resolved' ? (u.rel ? `${u.rel}/${p.to}` : p.to) : relOf(p.row),
        status: u.status,
        reason: u.reason,
        sidecars: p.sidecars,
        companion: p.companion
      }
      if (out.items.length < limit) out.items.push(dto)
      else if (u.status !== 'move' && u.status !== 'unchanged' && notable.length < 200) notable.push(dto)
    }
  }
  out.items.push(...notable)
  return out
}

export function applyOrganize(ids: number[], opts: OrganizeOptions): Promise<FileOpResultDTO> {
  return exclusive(
    async () => {
      const plan = planOrganize(ids, opts)
      const ops: PlannedOp[] = []
      let photos = 0
      let skipped = 0
      for (const u of plan.units) {
        for (const p of u.photos) {
          if (!p.files.length) {
            skipped++
            continue
          }
          photos++
          for (const f of p.files) ops.push({ fileId: f.fileId, photoId: p.row.photo_id, role: f.role, from: f.from, to: f.to })
        }
      }
      if (!ops.length)
        return { batchId: null, done: 0, failed: 0, skipped, state: 'noop', errors: [], label: t('core.fileops.nothingToOrganize'), cancelled: false }
      const label = t('core.fileops.organizeLabel', { count: photos })
      const options: MoveBatchOptions = { removeEmpty: opts.removeEmpty, createdDirs: [] }
      const batchId = createBatch(core.sql.db, { op: 'move', label, template: opts.template, ops, options })
      const o = await executeMove(batchId, 'forward', label)
      afterRun(o, 'organize', true)
      if (o.done) registerUndo(batchId, label)
      return result(o, skipped, label)
    },
    { moves: true }
  )
}
