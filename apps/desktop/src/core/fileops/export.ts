import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { ExportInfoDTO, ExportOptions, ExportResultDTO } from '@shared/contract/fileops'
import { core } from '../ctx'
import { readOnlyRootAt } from '../protected'
import { decodeInput, locateMany, type PhotoLocator } from '../photos'
import { cancelJob, startJob } from '../scheduler'
import { chunks, qs } from '../util'
import type { CatalogFields, ExportFileParams, ExportFileResult } from '../../media/fileops'
import { parseTemplate, planNames, renderStem, splitName, type PlanInput } from './template'
import { log } from '../../node/log'

/** Export (LIB-10): selection → folder as byte-exact originals or resized JPEGs. Originals are only ever read. */

interface MetaRow {
  photo_id: number
  taken_local: number | null
  camera_make: string | null
  camera_model: string | null
  rating: number
  color_label: string | null
  title: string | null
  caption: string | null
  city: string | null
}

export function exportInfo(ids: number[]): ExportInfoDTO {
  const info: ExportInfoDTO = { count: 0, bytes: 0, offline: 0, raw: 0, video: 0 }
  for (const l of locateMany(ids)) {
    info.count++
    info.bytes += l.size
    if (l.rootStatus !== 'online' || l.fileStatus !== 'present') info.offline++
    if (l.mt === 'raw') info.raw++
    if (l.mt === 'video') info.video++
  }
  return info
}

interface ExportTagRow {
  photo_id: number
  name: string
  path: string
}

function catalogFields(ids: number[]): { meta: Map<number, MetaRow>; tags: Map<number, { keywords: string[]; hierarchical: string[] }> } {
  const meta = new Map<number, MetaRow>()
  const tags = new Map<number, { keywords: string[]; hierarchical: string[] }>()
  for (const c of chunks(ids)) {
    const rows = core.sql.db
      .prepare<unknown[], MetaRow>(
        `SELECT p.id AS photo_id, p.taken_local, m.camera_make, m.camera_model, p.rating, p.color_label, p.title, p.caption, l.city
         FROM photos p LEFT JOIN photo_metadata m ON m.photo_id = p.id LEFT JOIN photo_location l ON l.photo_id = p.id
         WHERE p.id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const r of rows) meta.set(r.photo_id, r)
    const tr = core.sql.db
      .prepare<unknown[], ExportTagRow>(
        `SELECT pt.photo_id, t.name, t.path FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.status = 'accepted' AND t.exportable = 1 AND t.kind <> 'category' AND pt.photo_id IN (${qs(c.length)})`
      )
      .all(...c)
    for (const row of tr) {
      let e = tags.get(row.photo_id)
      if (!e) tags.set(row.photo_id, (e = { keywords: [], hierarchical: [] }))
      e.keywords.push(row.name)
      if (row.path.includes('|')) e.hierarchical.push(row.path)
    }
  }
  return { meta, tags }
}

let running = false
/** Same as Cancel in the job center: stops after the files being written (a cancel before a run starts has no effect). */
export function cancelExport(): void {
  if (running) cancelJob('export')
}

export async function runExport(ids: number[], destToken: string, opts: ExportOptions): Promise<ExportResultDTO> {
  if (running) throw new RpcError('CONFLICT', t('core.fileops.exportRunning'))
  const dest = await core.main.call<string | null>('main.resolvePathToken', { token: destToken })
  if (!dest) throw new RpcError('PERMISSION', t('core.fileops.exportFolderExpired'))
  const readOnly = readOnlyRootAt(dest)
  if (readOnly) throw new RpcError('VALIDATION', t('core.fileops.targetReadOnly', { name: readOnly }))
  mkdirSync(dest, { recursive: true })
  if (!statSync(dest).isDirectory()) throw new RpcError('VALIDATION', t('core.fileops.exportNotFolder'))
  const parts = parseTemplate(opts.template)
  running = true
  const job = startJob('export', { label: t('core.jobs.preparingExport') })
  const out: ExportResultDTO = { done: 0, failed: 0, skipped: 0, bytes: 0, dest, cancelled: false, errors: [] }
  try {
    const locs = locateMany(ids)
    const { meta, tags } = catalogFields(ids)
    locs.sort((a, b) => (meta.get(a.photoId)?.taken_local ?? Infinity) - (meta.get(b.photoId)?.taken_local ?? Infinity) || a.name.localeCompare(b.name))
    const withSidecar = opts.mode === 'original' && opts.metadata !== 'none' && opts.sidecars
    // `from` is a sentinel (no real name): nothing in the destination is vacated by this batch.
    const inputs: PlanInput[] = locs.map((l, i) => {
      const m = meta.get(l.photoId)
      const { stem, ext } = splitName(l.name)
      const outExt = opts.mode === 'jpeg' ? 'jpg' : ext
      return {
        key: l.photoId,
        folder: 'dest',
        from: '',
        desiredStem: renderStem(parts, {
          stem,
          ext: outExt,
          taken: m?.taken_local ?? null,
          camera: m?.camera_model ?? null,
          make: m?.camera_make ?? null,
          rating: m?.rating ?? 0,
          city: m?.city ?? null,
          seq: i + 1
        }),
        ext: outExt,
        sidecars: withSidecar && l.sidecar ? [{ key: l.photoId, from: `\u0000.${splitName(l.sidecar).ext || 'xmp'}` }] : [],
        blocked: l.rootStatus !== 'online' ? t('core.fileops.sourceOffline') : l.fileStatus !== 'present' ? t('core.fileops.fileMissing') : undefined
      }
    })
    const plan = planNames(inputs, () => readdirSync(dest), { onConflict: opts.onConflict })
    const byId = new Map<number, PhotoLocator>(locs.map((l) => [l.photoId, l]))
    const total = plan.length
    const label = t('core.jobs.exporting', { count: total })
    const started = Date.now()
    const progress = () => {
      const n = out.done + out.failed + out.skipped
      const rate = n / Math.max(1, (Date.now() - started) / 1000)
      job.update({ label, done: n, total, failed: out.failed, rate, etaSec: rate > 0 ? Math.round((total - n) / rate) : null })
      core.emit('fileops.progress', { op: 'export', done: n, total, message: label })
    }
    progress()
    let next = 0
    const worker = async () => {
      while (next < plan.length) {
        try {
          await job.checkpoint() // waits while paused
        } catch {
          break // JobCancelled
        }
        if (next >= plan.length) break
        const p = plan[next++]
        const l = byId.get(p.key)!
        if (p.status === 'blocked' || p.status === 'skipped') {
          out.skipped++
          if (p.reason) out.errors.push({ name: l.name, error: p.reason })
          progress()
          continue
        }
        const m = meta.get(l.photoId)
        const kw = tags.get(l.photoId)
        const catalog: CatalogFields | null =
          opts.metadata === 'none' || !m
            ? null
            : { rating: m.rating, label: m.color_label, title: m.title, caption: m.caption, keywords: kw?.keywords ?? [], hierarchical: kw?.hierarchical ?? [] }
        const params: ExportFileParams = {
          input: decodeInput(l),
          sidecar: l.sidecar,
          out: join(dest, p.to),
          sidecarOut: p.sidecars[0] ? join(dest, p.sidecars[0].to) : null,
          mode: opts.mode,
          longEdge: opts.longEdge,
          quality: opts.quality,
          metadata: opts.metadata,
          catalog
        }
        try {
          const r = await core.media.call<ExportFileResult>('exportFile', params)
          out.done++
          out.bytes += r.bytes
          for (const w of r.warnings) out.errors.push({ name: p.to, error: w })
        } catch (e) {
          out.failed++
          out.errors.push({ name: l.name, error: e instanceof Error ? e.message : String(e) })
          log.warn('export failed', { photo: l.photoId, err: String(e) })
        }
        progress()
      }
    }
    await Promise.all(Array.from({ length: opts.mode === 'jpeg' ? 3 : 2 }, worker))
    out.cancelled = job.cancelled
    out.errors = out.errors.slice(0, 100)
    return out
  } finally {
    running = false
    job.end()
    core.emit('fileops.progress', { op: 'export', done: out.done, total: out.done, message: 'done' })
  }
}
