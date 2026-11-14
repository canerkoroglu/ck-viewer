import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import type { MutationResult } from '@shared/contract'
import {
  PROVIDER_KINDS,
  ProviderParamsSchema,
  type AiDescriptionDTO,
  type EgressRowDTO,
  type LlmProviderDTO,
  type LlmRunResultDTO,
  type LocalEndpointDTO,
  type PayloadFields,
  type ProviderKind,
  type ProviderParams
} from '@shared/contract/llm'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import { setExternalJob } from '../scheduler'
import { setColumn } from '../mutate'
import { notifyChanged } from '../tasks/media-tasks'
import { countryNameOf } from '../util'
import { log } from '../../node/log'
import { stamp } from '../fileops/restore'
import type { ChatImage, ChatRequest } from './adapters'
import { classifyEndpoint, localityOf } from './locality'
import { buildContext, enabledFields, FIELD_LABELS, type FieldKey, type PhotoFacts } from './redact'
import { cleanCaption, describePrompt, parseRewriteAnswer, parseTagsAnswer, rewritePrompt, tagsPrompt, TEST_PROMPT } from './prompts'
import type { ConsentMode, ConsentRequest, ConsentResult, LlmCallResult, LlmPurpose, ProbeResult } from './wire'

/** LLM providers and use cases in Core: registry, payload building/redaction, consent, ai_egress_log. */

const MAX_PHOTOS = 100
const IMAGE_EDGE = 1024

/** params_json = public params + consent bookkeeping (never exposed for editing). */
const StoredParams = ProviderParamsSchema.extend({
  lanConfirmed: z.boolean().default(false),
  localImagesConfirmed: z.boolean().default(false)
})
type Stored = z.output<typeof StoredParams>

interface ProviderRow {
  id: number
  kind: string
  name: string
  base_url: string | null
  model: string
  locality: 'local' | 'cloud'
  params_json: string
  secret_blob: Buffer | null
  enabled: number
  created_at: number
  updated_at: number
}

interface Provider {
  row: ProviderRow
  kind: ProviderKind
  baseUrl: string
  params: Stored
}

const isKind = (k: string): k is ProviderKind => (PROVIDER_KINDS as readonly string[]).includes(k)

function storedParams(json: string): Stored {
  let raw: unknown = {}
  try {
    raw = JSON.parse(json)
  } catch {
    raw = {}
  }
  const r = StoredParams.safeParse(raw)
  return r.success ? r.data : StoredParams.parse({})
}

function load(row: ProviderRow): Provider {
  const kind: ProviderKind = isKind(row.kind) ? row.kind : 'openai_compatible'
  return { row, kind, baseUrl: classifyEndpoint(kind, row.base_url).baseUrl, params: storedParams(row.params_json) }
}

function toDto(p: Provider): LlmProviderDTO {
  const c = classifyEndpoint(p.kind, p.baseUrl)
  const { lanConfirmed: _lan, localImagesConfirmed, ...params } = p.params
  return {
    id: p.row.id,
    kind: p.kind,
    name: p.row.name,
    baseUrl: c.baseUrl,
    model: p.row.model,
    locality: p.row.locality,
    scope: c.scope,
    host: c.host,
    params,
    hasKey: !!p.row.secret_blob?.length,
    enabled: !!p.row.enabled,
    localImagesConfirmed,
    createdAt: p.row.created_at,
    updatedAt: p.row.updated_at
  }
}

const rowById = (id: number) => core.sql.q('SELECT * FROM llm_providers WHERE id = ?').get(id) as ProviderRow | undefined

export function listProviders(): LlmProviderDTO[] {
  return (core.sql.q('SELECT * FROM llm_providers ORDER BY name COLLATE NOCASE').all() as ProviderRow[]).map((r) => toDto(load(r)))
}

export interface SaveProvider {
  id?: number
  kind: ProviderKind
  name: string
  baseUrl: string | null
  model: string
  params: ProviderParams
  enabled: boolean
  secret?: string | null
  lanConfirmed?: boolean
}

export function saveProvider(p: SaveProvider): LlmProviderDTO {
  const c = classifyEndpoint(p.kind, p.baseUrl)
  if (c.error) throw new RpcError('VALIDATION', c.error)
  const prev = p.id ? rowById(p.id) : undefined
  if (p.id && !prev) throw new RpcError('NOT_FOUND', 'Provider not found')
  const old = prev ? load(prev) : null
  const sameHost = !!old && classifyEndpoint(old.kind, old.baseUrl).host === c.host
  const lanConfirmed = p.lanConfirmed ?? (sameHost ? old!.params.lanConfirmed : false)
  const stored: Stored = { ...p.params, lanConfirmed, localImagesConfirmed: sameHost ? old!.params.localImagesConfirmed : false }
  let secret: Buffer | null = prev?.secret_blob ?? null
  if (p.secret === null) secret = null
  else if (typeof p.secret === 'string') {
    secret = Buffer.from(p.secret, 'base64')
    if (!secret.length) throw new RpcError('VALIDATION', 'Invalid sealed key')
  }
  // A key sealed for one endpoint is never silently reused for another host.
  if (old && !sameHost && p.secret === undefined) secret = null
  const locality = localityOf(c.scope, lanConfirmed)
  const now = Date.now()
  let id = p.id
  if (id) {
    core.sql
      .q(
        `UPDATE llm_providers SET kind = ?, name = ?, base_url = ?, model = ?, locality = ?, params_json = ?, secret_blob = ?, enabled = ?, updated_at = ? WHERE id = ?`
      )
      .run(p.kind, p.name.trim(), c.baseUrl, p.model.trim(), locality, JSON.stringify(stored), secret, p.enabled ? 1 : 0, now, id)
  } else {
    id = Number(
      core.sql
        .q(
          `INSERT INTO llm_providers(kind, name, base_url, model, locality, params_json, secret_blob, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`
        )
        .run(p.kind, p.name.trim(), c.baseUrl, p.model.trim(), locality, JSON.stringify(stored), secret, p.enabled ? 1 : 0, now, now).lastInsertRowid
    )
  }
  core.emit('llm.changed', {})
  return toDto(load(rowById(id)!))
}

export function deleteProvider(id: number): void {
  core.sql.q('DELETE FROM llm_providers WHERE id = ?').run(id)
  core.emit('llm.changed', {})
}

function provider(id: number): Provider {
  const row = rowById(id)
  if (!row) throw new RpcError('NOT_FOUND', 'AI provider not found')
  if (!row.enabled) throw new RpcError('VALIDATION', `${row.name} is disabled`)
  const p = load(row)
  const c = classifyEndpoint(p.kind, p.baseUrl)
  if (c.error) throw new RpcError('VALIDATION', c.error)
  return p
}

// ---------------------------------------------------------------------------------------------
// Egress log, consent, transport.

function egress(p: Provider, purpose: LlmPurpose, photoCount: number, fields: string[], bytes: number, consent: ConsentMode, status: string): void {
  core.sql
    .q(
      `INSERT INTO ai_egress_log(provider_id, provider_name, purpose, photo_count, fields_sent, bytes_sent, consent, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(p.row.id, p.row.name, purpose, photoCount, JSON.stringify(fields), bytes, consent, status.slice(0, 300), Date.now())
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function ensureOnline(): Promise<void> {
  if (await core.main.call<boolean>('main.isOffline', {})) {
    throw new RpcError('UNAVAILABLE', 'Offline mode is on. Turn it off in Settings › Privacy to use AI providers.')
  }
}

async function askConsent(
  p: Provider,
  purpose: LlmPurpose,
  purposeLabel: string,
  n: { requests: number; photos: number; images: boolean },
  fields: FieldKey[],
  extra: string[]
): Promise<ConsentResult> {
  const req: ConsentRequest = {
    providerId: p.row.id,
    providerName: p.row.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    locality: p.row.locality,
    purpose,
    purposeLabel,
    requests: n.requests,
    photoCount: n.photos,
    image: n.images ? { maxEdge: IMAGE_EDGE } : null,
    fields: fields.map((f) => FIELD_LABELS[f]),
    extra,
    localImagesConfirmed: p.params.localImagesConfirmed
  }
  let r: ConsentResult
  try {
    r = await core.main.call<ConsentResult>('main.llm.consent', req)
  } catch (e) {
    egress(p, purpose, n.photos, fields, 0, 'denied', `blocked: ${errText(e)}`)
    throw new RpcError('UNAVAILABLE', errText(e))
  }
  if (!r.granted) egress(p, purpose, n.photos, fields, 0, 'denied', 'denied by user')
  if (r.confirmedLocalImages) {
    const stored: Stored = { ...p.params, localImagesConfirmed: true }
    core.sql.q('UPDATE llm_providers SET params_json = ? WHERE id = ?').run(JSON.stringify(stored), p.row.id)
    p.params = stored
  }
  return r
}

async function call(p: Provider, token: string, purpose: LlmPurpose, chat: ChatRequest): Promise<LlmCallResult> {
  const row = rowById(p.row.id)!
  return core.main.call<LlmCallResult>('main.llm.request', {
    token,
    purpose,
    provider: {
      id: p.row.id,
      kind: p.kind,
      baseUrl: p.baseUrl,
      model: p.row.model,
      params: p.params,
      locality: row.locality,
      secret: row.secret_blob?.length ? new Uint8Array(row.secret_blob) : null
    },
    chat
  })
}

// ---------------------------------------------------------------------------------------------
// Photo use cases.

let cancelRequested = false
let running = false
export function cancelLlm(): void {
  cancelRequested = true
}

interface FactsRow {
  taken_local: number | null
  title: string | null
  caption: string | null
  camera_make: string | null
  camera_model: string | null
  city: string | null
  admin1: string | null
  country_cc: string | null
  lat: number | null
  lon: number | null
}

function factsOf(photoId: number, filename: string): PhotoFacts {
  const r = core.sql
    .q(
      `SELECT p.taken_local, p.title, p.caption, m.camera_make, m.camera_model, l.city, l.admin1, l.country_cc, l.lat, l.lon
       FROM photos p LEFT JOIN photo_metadata m ON m.photo_id = p.id LEFT JOIN photo_location l ON l.photo_id = p.id WHERE p.id = ?`
    )
    .get(photoId) as FactsRow | undefined
  const tags = (
    core.sql
      .q(`SELECT t.name FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = ? AND pt.status = 'accepted' AND t.kind <> 'category'`)
      .all(photoId) as { name: string }[]
  ).map((t) => t.name)
  const people = (
    core.sql.q(`SELECT pe.name FROM photo_people pp JOIN people pe ON pe.id = pp.person_id WHERE pp.photo_id = ?`).all(photoId) as { name: string }[]
  ).map((x) => x.name)
  const model = r?.camera_model ?? null
  const make = r?.camera_make?.split(' ')[0] ?? null
  return {
    taken: r?.taken_local ?? null,
    camera: model && make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : (model ?? make),
    tags,
    title: r?.title ?? null,
    caption: r?.caption ?? null,
    city: r?.city ?? null,
    admin1: r?.admin1 ?? null,
    country: r?.country_cc ? (countryNameOf(r.country_cc) ?? r.country_cc) : null,
    lat: r?.lat ?? null,
    lon: r?.lon ?? null,
    people,
    filename
  }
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
  const names = r.fields.people ? [] : (core.sql.q('SELECT name FROM people').all() as { name: string }[]).map((x) => x.name)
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

/** Existing vocabulary (names only), most used first; folded name → tag id with the most photos. */
function vocabulary(limit: number): { names: string[]; byFold: Map<string, number> } {
  const rows = core.sql.q(`SELECT id, name FROM tags WHERE kind IN ('user','imported','ai_vocab') ORDER BY photo_count DESC, name LIMIT ?`).all(limit * 2) as {
    id: number
    name: string
  }[]
  const byFold = new Map<string, number>()
  const names: string[] = []
  for (const r of rows) {
    const k = r.name.toLowerCase()
    if (byFold.has(k)) continue
    byFold.set(k, r.id)
    names.push(r.name)
    if (names.length >= limit) break
  }
  return { names, byFold }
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

// ---------------------------------------------------------------------------------------------
// Text-only use cases.

async function textRequest(
  p: Provider,
  purpose: LlmPurpose,
  label: string,
  chat: ChatRequest,
  extra: string[],
  logFields: string[]
): Promise<LlmCallResult | null> {
  await ensureOnline()
  const consent = await askConsent(p, purpose, label, { requests: 1, photos: 0, images: false }, [], extra)
  if (!consent.granted || !consent.token) return null
  try {
    const r = await call(p, consent.token, purpose, chat)
    egress(p, purpose, 0, logFields, r.bytesSent, consent.mode, 'ok')
    return r
  } catch (e) {
    egress(p, purpose, 0, logFields, 0, consent.mode, `error: ${errText(e)}`)
    throw new RpcError('INTERNAL', errText(e))
  } finally {
    core.emit('llm.changed', {})
  }
}

export async function testProvider(id: number): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const row = rowById(id)
  if (!row) throw new RpcError('NOT_FOUND', 'AI provider not found')
  const p = load(row)
  try {
    const r = await textRequest(p, 'test', 'Test connection', TEST_PROMPT, ['A fixed test prompt (“Reply with OK”)'], ['test_prompt'])
    if (!r) return { ok: false, message: 'Cancelled — nothing was sent', latencyMs: 0 }
    return { ok: true, message: `Connected to ${row.model}: “${r.text.slice(0, 80)}”`, latencyMs: r.latencyMs }
  } catch (e) {
    return { ok: false, message: errText(e), latencyMs: 0 }
  }
}

function placeNames(limit: number): string[] {
  const rows = core.sql
    .q(
      `SELECT city AS name, count(*) AS n FROM photo_location WHERE city IS NOT NULL GROUP BY city
       UNION ALL SELECT country_cc AS name, count(*) AS n FROM photo_location WHERE country_cc IS NOT NULL GROUP BY country_cc
       ORDER BY n DESC LIMIT ?`
    )
    .all(limit) as { name: string; n: number }[]
  return [...new Set(rows.map((r) => (/^[A-Z]{2}$/.test(r.name) ? (countryNameOf(r.name) ?? r.name) : r.name)))]
}

export async function rewriteSearch(providerId: number, text: string, includePeople: boolean): Promise<{ query: string; explanation: string | null }> {
  const p = provider(providerId)
  const tags = vocabulary(300).names
  const places = placeNames(200)
  const people = includePeople
    ? (core.sql.q('SELECT name FROM people WHERE hidden = 0 ORDER BY photo_count DESC LIMIT 300').all() as { name: string }[]).map((r) => r.name)
    : []
  const extra = ['Your search text', 'Today’s date', `Tag names (${tags.length})`, `Place names (${places.length})`]
  if (people.length) extra.push(`${FIELD_LABELS.people} (${people.length})`)
  const logFields = ['query', 'today', 'tag_vocabulary', 'place_vocabulary', ...(people.length ? ['person_vocabulary'] : [])]
  const today = new Date().toISOString().slice(0, 10)
  const r = await textRequest(p, 'rewrite', 'Rewrite a search', rewritePrompt(text, { tags, places, people }, today), extra, logFields)
  if (!r) throw new RpcError('CANCELLED', 'Nothing was sent')
  try {
    return parseRewriteAnswer(r.text)
  } catch (e) {
    throw new RpcError('INTERNAL', errText(e))
  }
}

export async function detectLocal(): Promise<LocalEndpointDTO[]> {
  await ensureOnline()
  return core.main.call<ProbeResult[]>('main.llm.probe', {})
}

// ---------------------------------------------------------------------------------------------
// Descriptions & egress log.

interface DescRow {
  id: number
  photo_id: number
  kind: AiDescriptionDTO['kind']
  text: string
  lang: string | null
  origin: 'local' | 'cloud'
  model_id: string
  provider_id: number | null
  provider_name: string | null
  status: AiDescriptionDTO['status']
  created_at: number
}

export function descriptions(photoId: number): AiDescriptionDTO[] {
  const rows = core.sql
    .q(
      `SELECT d.*, p.name AS provider_name FROM ai_descriptions d LEFT JOIN llm_providers p ON p.id = d.provider_id
       WHERE d.photo_id = ? AND d.status <> 'rejected' ORDER BY d.created_at DESC LIMIT 20`
    )
    .all(photoId) as DescRow[]
  return rows.map((r) => ({
    id: r.id,
    photoId: r.photo_id,
    kind: r.kind,
    text: r.text,
    lang: r.lang,
    origin: r.origin,
    modelId: r.model_id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    status: r.status,
    createdAt: r.created_at
  }))
}

export async function applyDescriptionAsCaption(id: number): Promise<MutationResult> {
  const d = core.sql.q('SELECT photo_id, text FROM ai_descriptions WHERE id = ?').get(id) as { photo_id: number; text: string } | undefined
  if (!d) throw new RpcError('NOT_FOUND', 'Description not found')
  const label = 'Use AI description as caption'
  const count = await setColumn([d.photo_id], 'caption', d.text, label)
  core.sql.q(`UPDATE ai_descriptions SET status = 'accepted' WHERE id = ?`).run(id)
  core.emit('llm.changed', {})
  return { count, undoable: true, label }
}

export function rejectDescription(id: number): void {
  const d = core.sql.q('SELECT photo_id FROM ai_descriptions WHERE id = ?').get(id) as { photo_id: number } | undefined
  if (!d) throw new RpcError('NOT_FOUND', 'Description not found')
  core.sql.q(`UPDATE ai_descriptions SET status = 'rejected' WHERE id = ?`).run(id)
  core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (?)').run(d.photo_id)
  core.emit('llm.changed', {})
}

interface EgressRow {
  id: number
  provider_id: number | null
  provider_name: string
  purpose: string
  photo_count: number
  fields_sent: string
  bytes_sent: number
  consent: string
  status: string
  created_at: number
}

const FieldList = z.array(z.string())

function egressDto(r: EgressRow): EgressRowDTO {
  let fields: string[] = []
  try {
    const parsed = FieldList.safeParse(JSON.parse(r.fields_sent))
    fields = parsed.success ? parsed.data : []
  } catch {
    fields = []
  }
  return {
    id: r.id,
    providerId: r.provider_id,
    providerName: r.provider_name,
    purpose: r.purpose,
    photoCount: r.photo_count,
    fields,
    bytesSent: r.bytes_sent,
    consent: r.consent,
    status: r.status,
    createdAt: r.created_at
  }
}

export function egressLog(limit: number, offset: number): { total: number; rows: EgressRowDTO[] } {
  const total = (core.sql.q('SELECT count(*) AS n FROM ai_egress_log').get() as { n: number }).n
  const rows = core.sql.q('SELECT * FROM ai_egress_log ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(limit, offset) as EgressRow[]
  return { total, rows: rows.map(egressDto) }
}

export async function exportEgressLog(destToken: string): Promise<{ path: string; count: number }> {
  const dest = await core.main.call<string | null>('main.resolvePathToken', { token: destToken })
  if (!dest) throw new RpcError('PERMISSION', 'The folder selection expired; choose the destination again')
  const rows = (core.sql.q('SELECT * FROM ai_egress_log ORDER BY created_at, id').all() as EgressRow[]).map(egressDto)
  const path = join(dest, `ck-viewer-ai-egress-${stamp()}.json`)
  writeFileSync(
    path,
    JSON.stringify({ exportedAt: new Date().toISOString(), rows: rows.map((r) => ({ ...r, time: new Date(r.createdAt).toISOString() })) }, null, 2),
    {
      flag: 'wx'
    }
  )
  return { path, count: rows.length }
}
