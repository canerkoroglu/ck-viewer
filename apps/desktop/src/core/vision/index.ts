import type { Database } from 'better-sqlite3'
import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { LocalTextDTO, VisionStatusDTO, VisionTask } from '@shared/contract/ai'
import { core } from '../ctx'
import { JobCancelled, dequeue, enqueue, getTask, registerTask, settled, startJob } from '../scheduler'
import { getAnalysis } from '../photos'
import { setting } from '../settings'
import { isInstalled, modelPath, modelSpec, modelVersion } from '../models'
import { notifyChanged } from '../tasks/media-tasks'
import { log } from '../../node/log'
import type { FlorenceFiles, FlorenceRunIn, FlorenceRunOut } from '../../ai/features/florence'
import type { FlorenceTask } from '../../ai/florence/tokenizer'

/**
 * On-device captions (AI-05) and text recognition (AI-06) with Florence-2 in the AI process. Two resumable scheduler
 * tasks, opt-in and only while the model is installed: `caption_local` (one sentence or a paragraph, per
 * `ai.captionDetail`; changing it re-captions) and `ocr` (after the caption so both passes share the encoded image).
 * Results land in `ai_descriptions` (origin 'local', no provider, model id + version) and in photos_fts.ai_text via
 * fts_dirty, so search finds captions and recognised text; `has:text` reads the OCR rows. "Describe on This Mac" /
 * "Recognize Text" run the same per-photo step as a job on the selection, also while the background tasks are off.
 */

export const FLORENCE = 'florence2-base-ft'
export const CAPTION_TASK = 'caption_local'
export const OCR_TASK = 'ocr'

type LocalKind = LocalTextDTO['kind']

/** Absolute model file paths, or null when the model is not (fully) installed. */
export function florenceFiles(): FlorenceFiles | null {
  if (!isInstalled(FLORENCE)) return null
  const vision = modelPath(FLORENCE, 'vision_encoder_fp16.onnx')
  const embed = modelPath(FLORENCE, 'embed_tokens_quantized.onnx')
  const encoder = modelPath(FLORENCE, 'encoder_model_quantized.onnx')
  const decoder = modelPath(FLORENCE, 'decoder_model_merged_quantized.onnx')
  const tokenizer = modelPath(FLORENCE, 'tokenizer.json')
  return vision && embed && encoder && decoder && tokenizer ? { vision, embed, encoder, decoder, tokenizer } : null
}

interface Prompt {
  task: FlorenceTask
  kind: LocalKind
  maxTokens: number
}

/** Florence task prompt, stored kind and token budget of a run. */
export function promptFor(task: VisionTask, detail: 'short' | 'detailed'): Prompt {
  if (task === 'ocr') return { task: '<OCR>', kind: 'ocr_text', maxTokens: 512 }
  return detail === 'short' ? { task: '<CAPTION>', kind: 'caption', maxTokens: 64 } : { task: '<MORE_DETAILED_CAPTION>', kind: 'detailed', maxTokens: 256 }
}

/**
 * Stores one local result. A photo keeps one pending local caption (short or detailed) and one pending text row per
 * model: the previous suggestion is replaced; empty text (nothing legible) only removes it. Text identical to a row
 * the user accepted or dismissed is not suggested again. Returns true when a row was written.
 */
export function storeLocalText(db: Database, photoId: number, kind: LocalKind, text: string, modelId: string, version: string, now = Date.now()): boolean {
  const group = JSON.stringify(kind === 'ocr_text' ? ['ocr_text'] : ['caption', 'detailed'])
  let wrote = false
  db.transaction(() => {
    db.prepare(
      `DELETE FROM ai_descriptions WHERE photo_id = ? AND origin = 'local' AND provider_id IS NULL AND model_id = ? AND status = 'suggested'
         AND kind IN (SELECT value FROM json_each(?))`
    ).run(photoId, modelId, group)
    const seen =
      text &&
      db
        .prepare('SELECT 1 FROM ai_descriptions WHERE photo_id = ? AND provider_id IS NULL AND model_id = ? AND kind = ? AND text = ?')
        .get(photoId, modelId, kind, text)
    if (text && !seen) {
      // confidence stays NULL: Florence reports none for generated text (AI-08).
      db.prepare(
        `INSERT INTO ai_descriptions(photo_id, kind, text, lang, origin, model_id, model_version, confidence, provider_id, status, created_at)
         VALUES (?, ?, ?, 'en', 'local', ?, ?, NULL, NULL, 'suggested', ?)`
      ).run(photoId, kind, text, modelId, version, now)
      wrote = true
    }
    db.prepare('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)').run(photoId)
  })()
  return wrote
}

/** Captions or reads one photo; returns true when a result row was written. */
async function runPhoto(files: FlorenceFiles, photoId: number, task: VisionTask, signal?: AbortSignal): Promise<boolean> {
  const img = await getAnalysis(photoId)
  const p = promptFor(task, setting('ai.captionDetail'))
  const req: FlorenceRunIn = { files, photoId, img, task: p.task, maxTokens: p.maxTokens }
  const r = await core.ai.call<FlorenceRunOut>('florence.run', req, { signal, timeoutMs: 300_000 })
  log.debug('florence', { photoId, task: p.task, ms: r.ms, tokens: r.tokens, complete: r.complete })
  return storeLocalText(core.sql.db, photoId, p.kind, r.text, FLORENCE, modelVersion(FLORENCE))
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function runTask(ids: number[], task: VisionTask, signal: AbortSignal): Promise<Map<number, string | null>> {
  const files = florenceFiles()
  if (!files) throw new Error('caption model is not installed')
  const errors = new Map<number, string | null>()
  const changed: number[] = []
  for (const id of ids) {
    if (signal.aborted) break
    try {
      if (await runPhoto(files, id, task, signal)) changed.push(id)
    } catch (err) {
      // Per-photo failure: returned to the scheduler, which records it as this photo's task error.
      errors.set(id, errText(err))
    }
  }
  notifyChanged(changed)
  return errors
}

const IMAGES = `p.media_type <> 'video'`

registerTask({
  name: CAPTION_TASK,
  // The caption length is part of the version: switching it re-captions every photo.
  get version() {
    return `1-${setting('ai.captionDetail')}`
  },
  get label() {
    return t('core.vision.jobs.describe')
  },
  resource: 'ai',
  priority: 70,
  batch: 2,
  background: true,
  after: ['thumb'],
  enabled: () => setting('ai.localCaptions') && florenceFiles() !== null,
  scopeSql: IMAGES,
  run: (ids, { signal }) => runTask(ids, 'caption', signal)
})

registerTask({
  name: OCR_TASK,
  version: '1',
  get label() {
    return t('core.vision.jobs.ocrTask')
  },
  resource: 'ai',
  priority: 71,
  batch: 2,
  background: true,
  // After the caption: the AI process still holds the photo's encoded image.
  after: ['thumb', CAPTION_TASK],
  enabled: () => setting('ai.ocr') && florenceFiles() !== null,
  scopeSql: IMAGES,
  run: (ids, { signal }) => runTask(ids, 'ocr', signal)
})

const taskName = (task: VisionTask) => (task === 'caption' ? CAPTION_TASK : OCR_TASK)

/** On-demand queues per task; one job per task drains its queue (photos added while it runs join it). */
const demand: Record<VisionTask, Set<number>> = { caption: new Set(), ocr: new Set() }
const draining = new Set<VisionTask>()

async function drain(task: VisionTask, files: FlorenceFiles): Promise<void> {
  draining.add(task)
  const q = demand[task]
  const job = startJob(`vision_${task}`, { label: t(task === 'caption' ? 'core.vision.jobs.describe' : 'core.vision.jobs.ocr'), total: q.size })
  const markDone = core.sql.q(
    `UPDATE processing_state SET status = 'done', version = ?, attempts = 0, last_error = NULL, updated_at = ? WHERE task = ? AND photo_id = ?`
  )
  let done = 0
  let failed = 0
  let lastError = ''
  try {
    for (const id of q) {
      await job.checkpoint()
      q.delete(id)
      try {
        if (await runPhoto(files, id, task, job.signal)) notifyChanged([id])
        // The background task need not repeat this photo.
        const def = getTask(taskName(task))
        if (def && markDone.run(def.version, Date.now(), def.name, id).changes) settled(def.name, [id])
      } catch (err) {
        if (job.cancelled) throw new JobCancelled()
        failed++
        lastError = errText(err)
        log.warn('local vision run failed', { photoId: id, task, err: lastError })
      }
      done++
      job.update({ done, failed, total: done + q.size })
    }
  } catch (err) {
    if (!(err instanceof JobCancelled)) log.error('local vision job failed', err)
  } finally {
    q.clear()
    draining.delete(task)
    job.end()
  }
  if (failed) core.emit('toast', { message: t('core.vision.result.failed', { count: failed, error: lastError }), kind: 'error' })
}

/** Queues photos for an on-demand caption / OCR run; returns how many photos were added. */
export function runNow(ids: number[], task: VisionTask): number {
  const files = florenceFiles()
  if (!files) throw new RpcError('VALIDATION', t('core.vision.errors.notInstalled'))
  const images = ids.length
    ? core.sql.col<number>(`SELECT p.id FROM photos p WHERE p.id IN (SELECT value FROM json_each(?)) AND ${IMAGES} ORDER BY p.id DESC`, JSON.stringify(ids))
    : []
  if (!images.length) throw new RpcError('VALIDATION', t('core.vision.errors.noImages'))
  for (const id of images) demand[task].add(id)
  if (!draining.has(task)) void drain(task, files)
  return images.length
}

interface TextRow {
  id: number
  kind: LocalKind
  text: string
  model_id: string
  model_version: string | null
  status: 'suggested' | 'accepted'
  created_at: number
}

/** Local caption and recognised text rows of a photo (any catalog model), newest first. */
export function localTexts(photoId: number): LocalTextDTO[] {
  const rows = core.sql.all<TextRow>(
    `SELECT id, kind, text, model_id, model_version, status, created_at FROM ai_descriptions
     WHERE photo_id = ? AND origin = 'local' AND provider_id IS NULL AND status <> 'rejected' AND kind IN ('caption','detailed','ocr_text')
     ORDER BY created_at DESC, id DESC LIMIT 10`,
    photoId
  )
  return rows.map((r) => {
    let modelName = r.model_id
    try {
      modelName = modelSpec(r.model_id).name
    } catch {
      // A model no longer in the catalog: its id is the best name there is.
    }
    return {
      id: r.id,
      kind: r.kind,
      text: r.text,
      modelId: r.model_id,
      modelName,
      modelVersion: r.model_version,
      status: r.status,
      createdAt: r.created_at
    }
  })
}

export function visionStatus(): VisionStatusDTO {
  const count = (sql: string, ...p: unknown[]) => core.sql.val<number>(sql, ...p) ?? 0
  const pending = (task: string) => count(`SELECT count(*) FROM processing_state WHERE task = ? AND status = 'pending'`, task)
  const rows = (kinds: string) =>
    count(`SELECT count(DISTINCT photo_id) FROM ai_descriptions WHERE origin = 'local' AND provider_id IS NULL AND status <> 'rejected' AND kind IN (${kinds})`)
  return {
    installed: florenceFiles() !== null,
    modelName: modelSpec(FLORENCE).name,
    captioned: rows(`'caption','detailed'`),
    withText: rows(`'ocr_text'`),
    pendingCaptions: pending(CAPTION_TASK),
    pendingOcr: pending(OCR_TASK)
  }
}

/** Settings hooks: turning a task on queues the library, off drops its queue; a new caption length re-captions. */
export function initVision(): void {
  core.hooks.on('settings.changed', ({ key, value }) => {
    const task = key === 'ai.localCaptions' || key === 'ai.captionDetail' ? CAPTION_TASK : key === 'ai.ocr' ? OCR_TASK : null
    if (!task) return
    if (value === false) dequeue(task)
    else enqueue(task)
  })
}

/** After the model is installed: start the background tasks that are switched on. */
export function afterFlorenceInstall(): void {
  enqueue(CAPTION_TASK)
  enqueue(OCR_TASK)
}
