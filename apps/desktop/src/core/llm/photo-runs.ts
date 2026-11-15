import { RpcError } from '@shared/rpc'
import type { LlmRunResultDTO, PayloadFields } from '@shared/contract/llm'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import { setExternalJob } from '../scheduler'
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
  /** Persists one answer; returns false when it carried nothing usable. */
  store(photoId: number, text: string, p: Provider): boolean
}

async function runPhotos(r: PhotoRun): Promise<LlmRunResultDTO> {
  if (running) throw new RpcError('CONFLICT', 'Another AI request is running')
  running = true
  try {
    return await photoBatch(r)
  } finally {
    running = false
  }
}

async function photoBatch(r: PhotoRun): Promise<LlmRunResultDTO> {
  const p = provider(r.providerId)
  if (!p.params.vision) throw new RpcError('VALIDATION', `${p.row.name} has vision turned off`)
  await ensureOnline()
  const capped = r.ids.slice(0, MAX_PHOTOS)
  const locs = locateMany(capped)
  const online = locs.filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present')
  const out: LlmRunResultDTO = { done: 0, failed: 0, skipped: r.ids.length - online.length, denied: false, cancelled: false, message: '', errors: [] }
  if (!online.length) return { ...out, message: 'No selected photo is available (offline or missing)' }
  const fieldKeys = enabledFields(r.fields)
  const consent = await askConsent(p, r.purpose, r.label, { requests: online.length, photos: online.length, images: true }, fieldKeys, r.extra)
  if (!consent.granted || !consent.token) return { ...out, denied: true, message: 'Nothing was sent' }

  cancelRequested = false
  // Every known person name is masked in free text unless names are allowed for this request.
  const names = r.fields.people ? [] : allPersonNames()
  const started = Date.now()
  const progress = (msg: string) => {
    const n = out.done + out.failed
    const rate = n / Math.max(1, (Date.now() - started) / 1000)
    setExternalJob('llm', {
      label: r.label,
      done: n,
      total: online.length,
      failed: out.failed,
      rate,
      etaSec: rate > 0 ? Math.round((online.length - n) / rate) : null,
      state: 'running'
    })
    core.emit('llm.progress', { purpose: r.purpose, done: n, total: online.length, message: msg })
  }
  try {
    progress(r.label)
    for (const l of online) {
      if (cancelRequested) {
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
        const useful = r.store(l.photoId, res.text, p)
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
    setExternalJob('llm', null)
    core.emit('llm.progress', { purpose: r.purpose, done: online.length, total: online.length, message: 'done' })
    core.emit('llm.changed', {})
  }
  notifyChanged(online.map((l) => l.photoId))
  const capNote = r.ids.length > MAX_PHOTOS ? ` (first ${MAX_PHOTOS} of ${r.ids.length})` : ''
  out.message = `${out.done} done${out.failed ? `, ${out.failed} failed` : ''}${out.skipped ? `, ${out.skipped} skipped` : ''}${capNote}`
  out.errors = out.errors.slice(0, 20)
  return out
}

export function describe(ids: number[], providerId: number, kind: 'caption' | 'detailed', fields: PayloadFields, lang?: string): Promise<LlmRunResultDTO> {
  const ins = core.sql.q(
    `INSERT INTO ai_descriptions(photo_id, kind, text, lang, origin, model_id, provider_id, status, created_at) VALUES (?,?,?,?,?,?,?, 'suggested', ?)`
  )
  const clearPrev = core.sql.q(`DELETE FROM ai_descriptions WHERE photo_id = ? AND kind = ? AND provider_id = ? AND status = 'suggested'`)
  const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  return runPhotos({
    purpose: 'describe',
    label: kind === 'caption' ? 'Describe photos (caption)' : 'Describe photos (detailed)',
    ids,
    providerId,
    fields,
    extra: [],
    build: (image, meta) => describePrompt(kind, image, meta, lang),
    store: (photoId, text, p) => {
      const caption = cleanCaption(text)
      if (!caption) return false
      core.sql.tx(() => {
        clearPrev.run(photoId, kind, p.row.id)
        ins.run(photoId, kind, caption, lang ?? null, p.row.locality, p.row.model, p.row.id, Date.now())
        dirty.run(photoId)
      })
      return true
    }
  })
}

export function suggestTags(ids: number[], providerId: number, fields: PayloadFields, max: number): Promise<LlmRunResultDTO> {
  const vocab = vocabulary(400)
  if (!vocab.names.length) throw new RpcError('VALIDATION', 'Create some tags first: suggestions only use your existing tags')
  // Never overwrites: existing accepted/rejected/user rows win (and the catalog trigger blocks AI overwrites).
  const ins = core.sql.q(
    `INSERT INTO photo_tags(photo_id, tag_id, status, source, confidence, model_id, created_at) VALUES (?,?, 'suggested', ?,?,?,?)
     ON CONFLICT(photo_id, tag_id) DO NOTHING`
  )
  let added = 0
  return runPhotos({
    purpose: 'tags',
    label: 'Suggest tags',
    ids,
    providerId,
    fields,
    extra: [`Tag names from your library (${vocab.names.length})`],
    build: (image, meta) => tagsPrompt(image, meta, vocab.names, max),
    store: (photoId, text, p) => {
      const picks = parseTagsAnswer(text, vocab.names, max)
      const source = p.row.locality === 'cloud' ? 'ai_cloud' : 'ai_local'
      core.sql.tx(() => {
        for (const t of picks) added += ins.run(photoId, vocab.byFold.get(t.name.toLowerCase())!, source, t.confidence, p.row.model, Date.now()).changes
      })
      return picks.length > 0
    }
  }).then((r) => {
    if (added) core.emit('tags.changed', {})
    return { ...r, message: `${r.message}; ${added} tag suggestion${added === 1 ? '' : 's'} added` }
  })
}
