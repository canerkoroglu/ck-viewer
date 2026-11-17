import { t } from '@shared/i18n'
import { RpcError } from '@shared/rpc'
import type { LocalEndpointDTO, RewriteResultDTO } from '@shared/contract/llm'
import { core } from '../ctx'
import { decodeInput, locateMany } from '../photos'
import type { ChatImage, ChatRequest } from './adapters'
import { egress } from './egress'
import { semanticAvailable } from './library-tools'
import { parseRewriteAnswer, rewritePrompt, TEST_PROMPT } from './prompts'
import { load, provider, rowById, type Provider } from './providers'
import { placeNames, visiblePersonNames, vocabulary } from './queries'
import { FIELD_LABELS } from './redact'
import { askConsent, call, ensureOnline, errText, IMAGE_EDGE } from './transport'
import type { LlmCallResult, LlmPurpose, ProbeResult } from './wire'

/** Single-request use cases: connection test, search rewrite (optionally with attached photos), local endpoint discovery. */

/** Photos a rewrite may carry as examples (only when the user attaches them). */
export const MAX_REWRITE_PHOTOS = 4

async function textRequest(
  p: Provider,
  purpose: LlmPurpose,
  label: string,
  /** Built after consent (attached images are only decoded once the user agreed). */
  chat: () => ChatRequest | Promise<ChatRequest>,
  extra: string[],
  logFields: string[],
  photos = 0
): Promise<LlmCallResult | null> {
  await ensureOnline()
  const consent = await askConsent(p, purpose, label, { requests: 1, photos, images: photos }, [], extra)
  if (!consent.granted || !consent.token) return null
  try {
    const r = await call(p, consent.token, purpose, await chat())
    egress(p, purpose, photos, logFields, r.bytesSent, consent.mode, 'ok')
    return r
  } catch (e) {
    // Logged in the egress log, then surfaced to the caller.
    egress(p, purpose, photos, logFields, 0, consent.mode, `error: ${errText(e)}`)
    throw new RpcError('INTERNAL', errText(e))
  } finally {
    core.emit('llm.changed', {})
  }
}

export async function testProvider(id: number): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const row = rowById(id)
  if (!row) throw new RpcError('NOT_FOUND', t('core.llm.errors.providerNotFound'))
  const p = load(row)
  try {
    const r = await textRequest(p, 'test', t('core.llm.purpose.test'), () => TEST_PROMPT, [t('core.llm.consent.testPrompt')], ['test_prompt'])
    if (!r) return { ok: false, message: t('core.llm.result.testCancelled'), latencyMs: 0 }
    return { ok: true, message: t('core.llm.result.testConnected', { model: row.model, reply: r.text.slice(0, 80) }), latencyMs: r.latencyMs }
  } catch (e) {
    // The failure is the test result shown to the user.
    return { ok: false, message: errText(e), latencyMs: 0 }
  }
}

/** `photoIds`: photos the user explicitly attached as examples (sent as ≤ 1024 px JPEGs after consent). */
export async function rewriteSearch(providerId: number, text: string, includePeople: boolean, photoIds: number[] = []): Promise<RewriteResultDTO> {
  const p = provider(providerId)
  const attached = locateMany(photoIds.slice(0, MAX_REWRITE_PHOTOS)).filter((l) => l.rootStatus === 'online' && l.fileStatus === 'present' && l.mt !== 'video')
  if (photoIds.length && !attached.length) throw new RpcError('VALIDATION', t('core.llm.errors.noAttachedPhoto'))
  if (attached.length && !p.params.vision) throw new RpcError('VALIDATION', t('core.llm.errors.visionOffRewrite', { name: p.row.name }))
  const tags = vocabulary(300).names
  const places = placeNames(200)
  const people = includePeople ? visiblePersonNames(300) : []
  const extra = [
    t('core.llm.consent.searchText'),
    t('core.llm.consent.today'),
    t('core.llm.consent.tagNames', { count: tags.length }),
    t('core.llm.consent.placeNames', { count: places.length })
  ]
  if (people.length) extra.push(t('core.llm.consent.withCount', { label: t(FIELD_LABELS.people), count: people.length }))
  const logFields = [
    'query',
    'today',
    'tag_vocabulary',
    'place_vocabulary',
    ...(people.length ? ['person_vocabulary'] : []),
    ...(attached.length ? ['image'] : [])
  ]
  const today = new Date().toISOString().slice(0, 10)
  const build = async () => {
    const imgs = await Promise.all(
      attached.map((l) => core.media.call<ChatImage>('jpegForUpload', { input: decodeInput(l), maxEdge: IMAGE_EDGE, quality: 85 }))
    )
    return rewritePrompt(text, { tags, places, people }, today, imgs)
  }
  const r = await textRequest(p, 'rewrite', t('core.llm.purpose.rewrite'), build, extra, logFields, attached.length)
  if (!r) throw new RpcError('CANCELLED', t('core.llm.result.nothingSent'))
  try {
    return { ...parseRewriteAnswer(r.text), semanticAvailable: semanticAvailable() }
  } catch (e) {
    // Unusable model answer → surfaced as an RPC error.
    throw new RpcError('INTERNAL', errText(e))
  }
}

export async function detectLocal(): Promise<LocalEndpointDTO[]> {
  await ensureOnline()
  return core.main.call<ProbeResult[]>('main.llm.probe', {})
}
