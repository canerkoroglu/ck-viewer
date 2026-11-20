import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { CollectionScope, CollectionSummaryDTO, PayloadFields, SummaryResultDTO } from '@shared/contract/llm'
import type { SelectionDTO } from '@shared/types'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import { closeQuery, idsOf, openQuery, resolveSelection } from '../query'
import type { ChatImage } from './adapters'
import { egress } from './egress'
import { countBy } from './library-tools'
import { cleanCaption, summaryPrompt } from './prompts'
import { provider } from './providers'
import { allPersonNames } from './queries'
import { cleanerFor, type FieldKey } from './redact'
import { askConsent, call, ensureOnline, errText } from './transport'

/**
 * "Summarize this collection" (LLM-05): aggregated, policy-filtered statistics of an album / smart album / event /
 * selection (plus, with explicit consent, a few small representative thumbnails) → a short text. Collection summaries
 * are kept in collection_summaries and shown in the browse header.
 */

const THUMB_EDGE = 512
const MAX_TEXT_SAMPLES = 12

export const scopeKey = (s: CollectionScope) => `${s.kind}:${s.id}`

interface NameRow {
  name: string
  generated: number
}

/** Display name of a collection (generated event titles count as place text: "Trip to Italy"). */
function collectionName(s: CollectionScope): NameRow | null {
  if (s.kind === 'album') return core.sql.get<NameRow>(`SELECT name, 0 AS generated FROM albums WHERE id = ? AND kind = 'album'`, s.id) ?? null
  if (s.kind === 'smart') return core.sql.get<NameRow>('SELECT name, 0 AS generated FROM collections WHERE id = ?', s.id) ?? null
  return core.sql.get<NameRow>('SELECT title AS name, 1 - user_title AS generated FROM events WHERE id = ?', s.id) ?? null
}

export interface CollectionStats {
  lines: string[]
  /** Payload fields that carried a value. */
  fields: FieldKey[]
}

const list = (rows: { value: string; photos: number }[]) => rows.map((r) => `${r.value} (${r.photos})`).join(', ')

/** Statistics block for the prompt; every value passes the request's payload policy. */
export function collectionStats(ids: number[], fields: PayloadFields, names: string[], title: NameRow | null): CollectionStats {
  const ctx = { fields, names }
  const clean = cleanerFor(fields, names)
  const sent = new Set<FieldKey>()
  const lines: string[] = []
  if (title && fields.text && (!title.generated || fields.place)) {
    lines.push(`Collection: ${clean(title.name)}`)
    sent.add('text')
  }
  const types = countBy(ids, 'media_type', 5, ctx)
  const videos = types.find((r) => r.value === 'video')?.photos ?? 0
  lines.push(`Items: ${ids.length}${videos ? ` (${videos} videos)` : ''}`)
  const add = (field: FieldKey, label: string, rows: { value: string; photos: number }[]) => {
    if (!rows.length) return
    lines.push(`${label}: ${list(rows)}`)
    sent.add(field)
  }
  if (fields.date) {
    const years = countBy(ids, 'year', 50, ctx)
    add('date', years.length > 1 ? 'Photos per year' : 'Photos per month', years.length > 1 ? years : countBy(ids, 'month', 24, ctx))
  }
  if (fields.tags) add('tags', 'Top tags', countBy(ids, 'tag', 25, ctx))
  if (fields.camera) add('camera', 'Cameras', countBy(ids, 'camera', 5, ctx))
  if (fields.place) {
    add('place', 'Countries', countBy(ids, 'country', 10, ctx))
    add('place', 'Cities', countBy(ids, 'city', 15, ctx))
  }
  if (fields.people) add('people', 'People', countBy(ids, 'person', 20, ctx))
  const ratings = countBy(ids, 'rating', 6, ctx).filter((r) => r.value !== '0')
  if (ratings.length) lines.push(`Ratings: ${ratings.map((r) => `${r.value}★ ${r.photos}`).join(', ')}`)
  const fav = countBy(ids, 'favorite', 2, ctx).find((r) => r.value === 'favorite')
  if (fav) lines.push(`Favorites: ${fav.photos}`)
  if (fields.text) {
    const texts = core.sql.col<string>(
      `SELECT trim(coalesce(p.title, '') || CASE WHEN p.title IS NOT NULL AND p.caption IS NOT NULL THEN ' — ' ELSE '' END || coalesce(p.caption, ''))
       FROM json_each(?) s JOIN photos p ON p.id = s.value WHERE coalesce(p.title, p.caption) IS NOT NULL ORDER BY p.rating DESC, p.taken_local LIMIT ?`,
      JSON.stringify(ids),
      MAX_TEXT_SAMPLES * 3
    )
    const samples = [...new Set(texts.map((s) => clean(s).slice(0, 200)).filter(Boolean))].slice(0, MAX_TEXT_SAMPLES)
    if (samples.length) {
      lines.push('Sample titles and captions:', ...samples.map((s) => `- ${s}`))
      sent.add('text')
    }
  }
  return { lines, fields: [...sent] }
}

/** Best-rated photos spread over time (favorites first), at most `n`. */
function representative(ids: number[], n: number): number[] {
  if (n <= 0) return []
  const top = core.sql.col(
    `SELECT p.id FROM json_each(?) s JOIN photos p ON p.id = s.value WHERE p.media_type <> 'video'
     ORDER BY p.favorite DESC, p.rating DESC, p.taken_local LIMIT 40`,
    JSON.stringify(ids)
  )
  const byTime = core.sql.col(`SELECT p.id FROM json_each(?) s JOIN photos p ON p.id = s.value ORDER BY p.taken_local, p.id`, JSON.stringify(top))
  if (byTime.length <= n) return byTime
  return Array.from({ length: n }, (_, i) => byTime[Math.floor(((i + 0.5) * byTime.length) / n)])
}

async function idsOfScope(s: CollectionScope): Promise<number[]> {
  const r = await openQuery({ source: { kind: s.kind, id: s.id }, collapseStacks: false }, new AbortController().signal)
  try {
    return idsOf(r.queryId)
  } finally {
    closeQuery(r.queryId)
  }
}

type Target = CollectionScope | { kind: 'selection'; sel: SelectionDTO }

export async function summarize(providerId: number, target: Target, fields: PayloadFields, images: number, lang?: string): Promise<SummaryResultDTO> {
  const p = provider(providerId)
  if (images > 0 && !p.params.vision) throw new RpcError('VALIDATION', t('core.llm.errors.visionOffSummary', { name: p.row.name }))
  const scope = target.kind === 'selection' ? null : target
  const title = scope ? collectionName(scope) : null
  if (scope && !title) throw new RpcError('NOT_FOUND', t('core.llm.errors.collectionNotFound'))
  const ids = target.kind === 'selection' ? resolveSelection(target.sel, 100_000) : await idsOfScope(target)
  if (!ids.length) throw new RpcError('VALIDATION', t('core.llm.errors.nothingToSummarize'))
  await ensureOnline()
  const names = fields.people ? [] : allPersonNames()
  const stats = collectionStats(ids, fields, names, title)
  const thumbs = locateMany(representative(ids, images)).filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present')
  const extra = [t('core.llm.consent.collectionStats')]
  const consent = await askConsent(
    p,
    'summary',
    scope ? t('core.llm.purpose.summarizeCollection') : t('core.llm.purpose.summarizeSelection'),
    { requests: 1, photos: thumbs.length, images: thumbs.length, maxEdge: THUMB_EDGE },
    stats.fields,
    extra
  )
  const base: SummaryResultDTO = { text: null, denied: false, saved: false, photoCount: ids.length, message: '' }
  if (!consent.granted || !consent.token) return { ...base, denied: true, message: t('core.llm.result.nothingSent') }
  const sent = ['photo_counts', ...stats.fields, ...(thumbs.length ? ['image'] : [])]
  let bytes = 0
  try {
    const imgs = await Promise.all(thumbs.map((l) => core.media.call<ChatImage>('jpegForUpload', { input: decodeInput(l), maxEdge: THUMB_EDGE, quality: 80 })))
    const res = await call(p, consent.token, 'summary', summaryPrompt(stats.lines, imgs, lang))
    bytes = res.bytesSent
    const text = cleanCaption(res.text)
    egress(p, 'summary', thumbs.length, sent, bytes, consent.mode, 'ok')
    if (scope) {
      core.sql
        .q(
          `INSERT INTO collection_summaries(scope, text, lang, origin, model_id, provider_id, photo_count, created_at) VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(scope) DO UPDATE SET text = excluded.text, lang = excluded.lang, origin = excluded.origin, model_id = excluded.model_id,
             provider_id = excluded.provider_id, photo_count = excluded.photo_count, created_at = excluded.created_at`
        )
        .run(scopeKey(scope), text, lang ?? null, p.row.locality, res.model ?? p.row.model, p.row.id, ids.length, Date.now())
    }
    return { ...base, text, saved: !!scope, message: scope ? t('core.llm.result.summarySaved') : t('core.llm.result.summaryReady') }
  } catch (e) {
    // Logged in the egress log, then surfaced to the sheet.
    egress(p, 'summary', thumbs.length, sent, bytes, consent.mode, `error: ${errText(e)}`)
    throw new RpcError('INTERNAL', errText(e))
  } finally {
    core.emit('llm.changed', {})
  }
}

interface SummaryRow {
  id: number
  text: string
  lang: string | null
  origin: 'local' | 'cloud'
  model_id: string
  provider_id: number | null
  provider_name: string | null
  photo_count: number
  created_at: number
}

export function collectionSummary(s: CollectionScope): CollectionSummaryDTO | null {
  const r = core.sql.get<SummaryRow>(
    `SELECT c.*, p.name AS provider_name FROM collection_summaries c LEFT JOIN llm_providers p ON p.id = c.provider_id WHERE c.scope = ?`,
    scopeKey(s)
  )
  if (!r) return null
  return {
    id: r.id,
    scope: s,
    text: r.text,
    lang: r.lang,
    origin: r.origin,
    modelId: r.model_id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    photoCount: r.photo_count,
    createdAt: r.created_at
  }
}

export function deleteSummary(s: CollectionScope): void {
  core.sql.q('DELETE FROM collection_summaries WHERE scope = ?').run(scopeKey(s))
  core.emit('llm.changed', {})
}
