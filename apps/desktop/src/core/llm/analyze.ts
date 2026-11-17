import { randomUUID } from 'node:crypto'
import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { AnalysisResultDTO, PayloadFields } from '@shared/contract/llm'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import type { ChatImage } from './adapters'
import { egress } from './egress'
import { analyzePrompt, cleanCaption } from './prompts'
import { provider } from './providers'
import { allPersonNames, factsOf } from './queries'
import { buildContext, enabledFields } from './redact'
import { askConsent, call, ensureOnline, errText, IMAGE_EDGE } from './transport'

/**
 * "Analyze selected photos" (LLM-05): the user's question + the selected photos (≤ 1024 px JPEGs, metadata stripped)
 * + their allowed metadata in one consented request. The answer can be saved as a suggested description.
 */

export const MAX_ANALYZE = 8

interface Analysis {
  photoIds: number[]
  text: string
  providerId: number
  origin: 'local' | 'cloud'
  modelId: string
  modelVersion: string | null
  lang: string | null
}

/** Recent answers awaiting "Save as description" (the renderer only holds the key, not trusted text). */
const recent = new Map<string, Analysis>()
const KEEP = 20

export async function analyze(ids: number[], providerId: number, question: string, fields: PayloadFields, lang?: string): Promise<AnalysisResultDTO> {
  const p = provider(providerId)
  if (!p.params.vision) throw new RpcError('VALIDATION', t('core.llm.errors.visionOff', { name: p.row.name }))
  const locs = locateMany(ids.slice(0, MAX_ANALYZE)).filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present' && l.mt !== 'video')
  const base: AnalysisResultDTO = { analysisId: null, text: null, denied: false, photoIds: [], message: '' }
  if (!locs.length) return { ...base, message: t('core.llm.result.noPhotoAvailable') }
  await ensureOnline()
  const names = fields.people ? [] : allPersonNames()
  const ctxs = locs.map((l) => buildContext(factsOf(l.photoId, l.name), fields, names))
  const used = [...new Set(ctxs.flatMap((c) => c.sent))]
  const consent = await askConsent(
    p,
    'analyze',
    t('core.llm.purpose.analyze'),
    { requests: 1, photos: locs.length, images: locs.length },
    enabledFields(fields),
    [t('core.llm.consent.question')]
  )
  if (!consent.granted || !consent.token) return { ...base, denied: true, message: t('core.llm.result.nothingSent') }
  const sent = ['question', 'image', ...used]
  let bytes = 0
  try {
    const imgs = await Promise.all(locs.map((l) => core.media.call<ChatImage>('jpegForUpload', { input: decodeInput(l), maxEdge: IMAGE_EDGE, quality: 85 })))
    const res = await call(
      p,
      consent.token,
      'analyze',
      analyzePrompt(
        question,
        imgs,
        ctxs.map((c) => c.lines),
        lang
      )
    )
    bytes = res.bytesSent
    egress(p, 'analyze', locs.length, sent, bytes, consent.mode, 'ok')
    const text = cleanCaption(res.text)
    const analysisId = randomUUID()
    recent.set(analysisId, {
      photoIds: locs.map((l) => l.photoId),
      text,
      providerId: p.row.id,
      origin: p.row.locality,
      modelId: p.row.model,
      modelVersion: res.model ?? null,
      lang: lang ?? null
    })
    for (const k of [...recent.keys()].slice(0, Math.max(0, recent.size - KEEP))) recent.delete(k)
    const capTotal = ids.length > MAX_ANALYZE ? ids.length : 0
    return {
      analysisId,
      text,
      denied: false,
      photoIds: locs.map((l) => l.photoId),
      message: t('core.llm.result.analyzed', { count: locs.length, capTotal, max: MAX_ANALYZE })
    }
  } catch (e) {
    // Logged in the egress log, then surfaced to the sheet.
    egress(p, 'analyze', locs.length, sent, bytes, consent.mode, `error: ${errText(e)}`)
    throw new RpcError('INTERNAL', errText(e))
  } finally {
    core.emit('llm.changed', {})
  }
}

/** Stores an answer as a suggested "detailed" description of each analysed photo (searchable, can become the caption). */
export function saveAnalysis(analysisId: string): { count: number } {
  const a = recent.get(analysisId)
  if (!a) throw new RpcError('NOT_FOUND', t('core.llm.errors.answerExpired'))
  const ins = core.sql.q(
    `INSERT INTO ai_descriptions(photo_id, kind, text, lang, origin, model_id, model_version, provider_id, status, created_at)
     SELECT p.id, 'detailed', ?, ?, ?, ?, ?, ?, 'suggested', ? FROM photos p WHERE p.id = ?`
  )
  const dirty = core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)')
  let count = 0
  core.sql.tx(() => {
    for (const id of a.photoIds) {
      count += ins.run(a.text, a.lang, a.origin, a.modelId, a.modelVersion, a.providerId, Date.now(), id).changes
      dirty.run(id)
    }
  })
  recent.delete(analysisId)
  core.emit('llm.changed', {})
  return { count }
}
