import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { LlmRunResultDTO, PayloadFields } from '@shared/contract/llm'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import { JobCancelled, startJob } from '../scheduler'
import { notifyChanged } from '../tasks/media-tasks'
import { log } from '../../node/log'
import type { ChatImage, ChatRequest } from './adapters'
import { egress } from './egress'
import { cleanCaption, describePrompt, parseTagsAnswer, tagsPrompt } from './prompts'
import { provider, type Provider } from './providers'
import { allPersonNames, factsOf, vocabulary } from './queries'
import { buildContext, enabledFields } from './redact'
import { askConsent, call, ensureOnline, errText, IMAGE_EDGE } from './transport'

/** Photo use cases (describe, suggest tags): one image + redacted metadata per request, run as a cancellable batch. */

const MAX_PHOTOS = 100

let cancelRequested = false
let running = false
export function cancelLlm(): void {
  cancelRequested = true
}

interface PhotoRun {
  purpose: 'describe' | 'tags'
  label: string
  ids: number[]
  providerId: number
  fields: PayloadFields
  extra: string[]
  /** Builds the request for one photo (image + redacted metadata lines). */
  build(image: ChatImage, meta: string[]): ChatRequest
  /**
   * Persists one answer; returns false when it carried nothing usable. `modelVersion` is the model the provider
   * reports having answered with (null when its response names none), stored next to the configured model id.
   */
  store(photoId: number, text: string, p: Provider, modelVersion: string | null): boolean
}

async function runPhotos(r: PhotoRun): Promise<LlmRunResultDTO> {
  if (running) throw new RpcError('CONFLICT', t('core.llm.errors.busy'))
  running = true
  try {
    return await photoBatch(r)
  } finally {
    running = false
  }
}

async function photoBatch(r: PhotoRun): Promise<LlmRunResultDTO> {
  const p = provider(r.providerId)
  if (!p.params.vision) throw new RpcError('VALIDATION', t('core.llm.errors.visionOff', { name: p.row.name }))
  await ensureOnline()
  const capped = r.ids.slice(0, MAX_PHOTOS)
  const locs = locateMany(capped)
  const online = locs.filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present')
  const out: LlmRunResultDTO = { done: 0, failed: 0, skipped: r.ids.length - online.length, denied: false, cancelled: false, message: '', errors: [] }
  if (!online.length) return { ...out, message: t('core.llm.result.noPhotoOnline') }
  const fieldKeys = enabledFields(r.fields)
  const consent = await askConsent(p, r.purpose, r.label, { requests: online.length, photos: online.length, images: 1 }, fieldKeys, r.extra)
  if (!consent.granted || !consent.token) return { ...out, denied: true, message: t('core.llm.result.nothingSent') }

  cancelRequested = false
  // Every known person name is masked in free text unless names are allowed for this request.
  const names = r.fields.people ? [] : allPersonNames()
  const started = Date.now()
  // Job center: pause waits between photos, cancel works like the sheet's Cancel button.
  const job = startJob('llm', { label: r.label, total: online.length })
  const progress = (msg: string) => {
    const n = out.done + out.failed
    const rate = n / Math.max(1, (Date.now() - started) / 1000)
    job.update({ done: n, failed: out.failed, rate, etaSec: rate > 0 ? Math.round((online.length - n) / rate) : null })
    core.emit('llm.progress', { purpose: r.purpose, done: n, total: online.length, message: msg })
  }
  try {
    progress(r.label)
    for (const l of online) {
      try {
        await job.checkpoint()
      } catch (e) {
        if (!(e instanceof JobCancelled)) throw e
      }
      if (cancelRequested || job.cancelled) {
        out.cancelled = true
        break
      }
      const ctx = buildContext(factsOf(l.photoId, l.name), r.fields, names)
      const sent = ['image', ...ctx.sent]
      let bytes = 0
      try {
        const img = await core.media.call<ChatImage>('jpegForUpload', { input: decodeInput(l), maxEdge: IMAGE_EDGE, quality: 85 })
        const res = await call(p, consent.token, r.purpose, r.build(img, ctx.lines))
        bytes = res.bytesSent
        const useful = r.store(l.photoId, res.text, p, res.model ?? null)
        egress(p, r.purpose, 1, sent, bytes, consent.mode, useful ? 'ok' : 'ok: no usable answer')
        if (useful) out.done++
        else out.skipped++
      } catch (e) {
        // Per-photo failure: counted, logged and reported in the result; the batch goes on.
        out.failed++
        out.errors.push({ photoId: l.photoId, error: errText(e) })
        egress(p, r.purpose, 1, sent, bytes, consent.mode, `error: ${errText(e)}`)
        log.warn('llm photo request failed', { photo: l.photoId, err: errText(e) })
        // Systematic failures (auth, endpoint, offline) would repeat for every photo.
        if (out.done === 0 && out.failed >= 3) break
      }
      progress(r.label)
    }
  } finally {
    job.end()
    core.emit('llm.progress', { purpose: r.purpose, done: online.length, total: online.length, message: 'done' })
    core.emit('llm.changed', {})
  }
  notifyChanged(online.map((l) => l.photoId))
  const capTotal = r.ids.length > MAX_PHOTOS ? r.ids.length : 0
  out.message = t('core.llm.result.run', { done: out.done, failed: out.failed, skipped: out.skipped, capTotal, max: MAX_PHOTOS })
  out.errors = out.errors.slice(0, 20)
  return out
}

export function describe(ids: number[], providerId: number, kind: 'caption' | 'detailed', fields: PayloadFields, lang?: string): Promise<LlmRunResultDTO> {
  // confidence is NULL on purpose: no supported provider reports one for generated text (AI-08).
  const ins = core.sql.q(
    `INSERT INTO ai_descriptions(photo_id, kind, text, lang, origin, model_id, model_version, confidence, provider_id, status, created_at)
     VALUES (?,?,?,?,?,?,?, NULL, ?, 'suggested', ?)`
  )
  const clearPrev = core.sql.q(`DELETE FROM ai_descriptions WHERE photo_id = ? AND kind = ? AND provider_id = ? AND status = 'suggested'`)
  const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  return runPhotos({
    purpose: 'describe',
    label: t(kind === 'caption' ? 'core.llm.purpose.describeCaption' : 'core.llm.purpose.describeDetailed'),
    ids,
    providerId,
    fields,
    extra: [],
    build: (image, meta) => describePrompt(kind, image, meta, lang),
    store: (photoId, text, p, modelVersion) => {
      const caption = cleanCaption(text)
      if (!caption) return false
      core.sql.tx(() => {
        clearPrev.run(photoId, kind, p.row.id)
        ins.run(photoId, kind, caption, lang ?? null, p.row.locality, p.row.model, modelVersion, p.row.id, Date.now())
        dirty.run(photoId)
      })
      return true
    }
  })
}

export function suggestTags(ids: number[], providerId: number, fields: PayloadFields, max: number): Promise<LlmRunResultDTO> {
  const vocab = vocabulary(400)
  if (!vocab.names.length) throw new RpcError('VALIDATION', t('core.llm.errors.noTags'))
  // Never overwrites: existing accepted/rejected/user rows win (and the catalog trigger blocks AI overwrites).
  const ins = core.sql.q(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, model_version, created_at) VALUES (?,?, 'suggested', ?,?,?,?,?)
     ON CONFLICT(photo_id, tag_id) DO NOTHING`
  )
  let added = 0
  return runPhotos({
    purpose: 'tags',
    label: t('core.llm.purpose.suggestTags'),
    ids,
    providerId,
    fields,
    extra: [t('core.llm.consent.tagVocabulary', { count: vocab.names.length })],
    build: (image, meta) => tagsPrompt(image, meta, vocab.names, max),
    store: (photoId, text, p, modelVersion) => {
      const picks = parseTagsAnswer(text, vocab.names, max)
      const source = p.row.locality === 'cloud' ? 'ai_cloud' : 'ai_local'
      core.sql.tx(() => {
        for (const pick of picks)
          added += ins.run(photoId, vocab.byFold.get(pick.name.toLowerCase())!, source, pick.confidence, p.row.model, modelVersion, Date.now()).changes
      })
      return picks.length > 0
    }
  }).then((r) => {
    if (added) core.emit('tags.changed', {})
    return { ...r, message: t('core.llm.result.tagSuggestions', { message: r.message, count: added }) }
  })
}
