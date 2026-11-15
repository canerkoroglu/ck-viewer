import { RpcError } from '@shared/rpc'
import type { LocalEndpointDTO } from '@shared/contract/llm'
import { core } from '../ctx'
import type { ChatRequest } from './adapters'
import { egress } from './egress'
import { parseRewriteAnswer, rewritePrompt, TEST_PROMPT } from './prompts'
import { load, provider, rowById, type Provider } from './providers'
import { placeNames, visiblePersonNames, vocabulary } from './queries'
import { FIELD_LABELS } from './redact'
import { askConsent, call, ensureOnline, errText } from './transport'
import type { LlmCallResult, LlmPurpose, ProbeResult } from './wire'

/** Text-only use cases: connection test, search rewrite, local endpoint discovery. */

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
    // Logged in the egress log, then surfaced to the caller.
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
    // The failure is the test result shown to the user.
    return { ok: false, message: errText(e), latencyMs: 0 }
  }
}

export async function rewriteSearch(providerId: number, text: string, includePeople: boolean): Promise<{ query: string; explanation: string | null }> {
  const p = provider(providerId)
  const tags = vocabulary(300).names
  const places = placeNames(200)
  const people = includePeople ? visiblePersonNames(300) : []
  const extra = ['Your search text', 'Today’s date', `Tag names (${tags.length})`, `Place names (${places.length})`]
  if (people.length) extra.push(`${FIELD_LABELS.people} (${people.length})`)
  const logFields = ['query', 'today', 'tag_vocabulary', 'place_vocabulary', ...(people.length ? ['person_vocabulary'] : [])]
  const today = new Date().toISOString().slice(0, 10)
  const r = await textRequest(p, 'rewrite', 'Rewrite a search', rewritePrompt(text, { tags, places, people }, today), extra, logFields)
  if (!r) throw new RpcError('CANCELLED', 'Nothing was sent')
  try {
    return parseRewriteAnswer(r.text)
  } catch (e) {
    // Unusable model answer → surfaced as an RPC error.
    throw new RpcError('INTERNAL', errText(e))
  }
}

export async function detectLocal(): Promise<LocalEndpointDTO[]> {
  await ensureOnline()
  return core.main.call<ProbeResult[]>('main.llm.probe', {})
}
