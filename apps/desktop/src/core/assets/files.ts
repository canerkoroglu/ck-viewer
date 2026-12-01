import { mkdirSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import { setting } from '../settings'
import { chunks, qs } from '../util'
import { locateTrashed, recordTrashed } from '../trash'
import { insideLibraryBundle } from '../protected'
import type { ExportFileParams, ExportFileResult } from '../../media/fileops'
import { log } from '../../node/log'

/** Originals for privileged OS operations in main: paths, trash bookkeeping and resized drag-out copies. */

/**
 * Paths for privileged OS operations in main (reveal, trash, drag-out). `readOnly`: in a read-only library folder or a
 * Photos library bundle — main never moves those to the Trash.
 */
export function paths({ ids }: { ids: number[] }): { id: number; path: string; online: boolean; size: number; sidecar: string | null; readOnly: boolean }[] {
  const readOnlyRoots = new Set(core.sql.col<number>(`SELECT id FROM roots WHERE read_only = 1`))
  return locateMany(ids).map((l) => ({
    id: l.photoId,
    path: l.path,
    online: l.rootStatus === 'online' && l.fileStatus === 'present',
    size: l.size,
    sidecar: l.sidecar,
    readOnly: readOnlyRoots.has(l.rootId) || insideLibraryBundle(l.path)
  }))
}

/**
 * Main moved these originals (and XMP sidecars) to the OS trash: journal them, keep a Recently Deleted entry
 * (snapshot of the user's edits + thumbnail, for Put Back), then remove them from the catalog (LIB-12).
 */
export async function trashed({ ids, batchId }: { ids: number[]; batchId: number }): Promise<void> {
  const now = Date.now()
  const rows = locateMany(ids)
  recordTrashed(rows, batchId, now)
  core.sql.tx(() => {
    const j = core.sql.q(
      `INSERT INTO file_ops_journal(batch_id, op, file_id, from_path, status, applied_at, photo_id, role) VALUES (?, 'trash', NULL, ?, 'applied', ?, ?, ?)`
    )
    for (const l of rows) {
      j.run(batchId, l.path, now, l.photoId, 'primary')
      if (l.sidecar) j.run(batchId, l.sidecar, now, l.photoId, 'sidecar_xmp')
    }
    for (const c of chunks(ids)) {
      // Forget the file rows too: a put-back file must register as new (an unchanged row without a photo never re-links).
      core.sql.db.prepare(`DELETE FROM files WHERE photo_id IN (${qs(c.length)}) AND role IN ('primary', 'sidecar_xmp')`).run(...c)
      core.sql.db.prepare(`DELETE FROM photos WHERE id IN (${qs(c.length)})`).run(...c)
    }
  })
  for (const c of chunks(ids)) core.thumbs.db.prepare(`DELETE FROM thumbnails WHERE photo_id IN (${qs(c.length)})`).run(...c)
  await core.hooks.emit('photos.removed', { ids })
  core.emit('query.invalidated', { reason: 'trash' })
  core.emit('library.changed', {})
}

/** Where a Recently Deleted item sits in the Trash now (main: "Show in Trash"). */
export const trashPath = ({ id }: { id: number }) => locateTrashed(id)

const DRAG_MAX = 50
const DRAG_DIR = join(tmpdir(), 'ck-viewer-drag')
/** Batches older than this are removed when a new resized drag starts (the drop target has long copied them). */
const DRAG_KEEP_MS = 15 * 60_000

/**
 * ⌥⇧-drag: resized JPEG copies (setting `drag.resized`: long edge, quality, metadata — GPS stripped by default) in a
 * fresh temp folder, in selection order. Progress goes to the renderers as `drag.progress`.
 */
export async function dragCopies({ ids }: { ids: number[] }): Promise<string[]> {
  if (ids.length > DRAG_MAX) {
    core.emit('toast', { message: t('core.assets.dragLimit', { count: DRAG_MAX }), kind: 'error' })
    return []
  }
  const order = new Map(ids.map((id, i) => [id, i]))
  const locs = locateMany(ids)
    .filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present' && l.mt !== 'video')
    .sort((a, b) => order.get(a.photoId)! - order.get(b.photoId)!)
  if (!locs.length) {
    core.emit('toast', { message: t('core.assets.nothingToDrag'), kind: 'info' })
    return []
  }
  mkdirSync(DRAG_DIR, { recursive: true })
  for (const name of await readdir(DRAG_DIR)) {
    const p = join(DRAG_DIR, name)
    // Removed meanwhile (another drag's cleanup): nothing to clean.
    const s = await stat(p).catch(() => null)
    if (s && Date.now() - s.mtimeMs > DRAG_KEEP_MS) await rm(p, { recursive: true, force: true })
  }
  const dir = join(DRAG_DIR, String(Date.now()))
  mkdirSync(dir, { recursive: true })
  const opts = setting('drag.resized')
  const used = new Set<string>()
  const plan = locs.map((l) => {
    const dot = l.name.lastIndexOf('.')
    const stem = dot > 0 ? l.name.slice(0, dot) : l.name
    let name = `${stem}.jpg`
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem} ${i}.jpg`
    used.add(name.toLowerCase())
    return { l, out: join(dir, name) }
  })
  const total = plan.length
  if (total > 1) core.emit('toast', { message: t('core.assets.preparingDrag', { count: total, px: opts.longEdge }), kind: 'info' })
  let done = 0
  core.emit('drag.progress', { done, total })
  const out: (string | null)[] = plan.map(() => null)
  let next = 0
  const worker = async () => {
    while (next < total) {
      const i = next++
      const { l, out: file } = plan[i]
      const params: ExportFileParams = {
        input: decodeInput(l),
        sidecar: l.sidecar,
        out: file,
        sidecarOut: null,
        mode: 'jpeg',
        longEdge: opts.longEdge,
        quality: opts.quality,
        metadata: opts.metadata,
        catalog: null
      }
      try {
        await core.media.call<ExportFileResult>('exportFile', params)
        out[i] = file
      } catch (err) {
        // The drag proceeds with the copies that succeeded.
        log.warn('drag copy failed', { id: l.photoId, err: String(err) })
      }
      core.emit('drag.progress', { done: ++done, total })
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, total) }, worker))
  return out.filter((p): p is string => p !== null)
}
