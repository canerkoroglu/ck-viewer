import { BrowserWindow, dialog } from 'electron'
import { randomBytes } from 'node:crypto'
import type { HandlerCtx } from '@shared/rpc'
import type { Locality } from '@shared/contract/llm'
import { allowHost, gatewayFetch, gatewayFetchRaw, isOffline, OfflineError } from './net'
import { openSecret } from './secrets'
import { log } from '../node/log'
import { buildRequest, parseError, parseModels, parseResponse, ProviderError } from '../core/llm/adapters'
import { classifyEndpoint, LOCAL_PRESETS, localityOf } from '../core/llm/locality'
import { FIELD_LABELS } from '../core/llm/redact'
import type { ConsentRequest, ConsentResult, LlmCall, LlmCallResult, LlmPurpose, ProbeResult } from '../core/llm/wire'

/**
 * LLM gateway in main (AI_ARCHITECTURE §6, SYSTEM_ARCHITECTURE §4.4). Consent is a native dialog shown here (a
 * compromised renderer can't fake it) and yields a short-lived consent token; requests must present a token whose
 * scope covers them. API keys are decrypted only here. Offline mode blocks everything; HTTPS goes through the
 * NetGateway (allowlist + egress log), plain HTTP only to loopback/LAN endpoints.
 */

interface Grant {
  providerId: number
  purpose: LlmPurpose
  locality: Locality
  remaining: number
  maxImages: number
  expires: number
}

const TOKEN_TTL = 30 * 60_000
const grants = new Map<string, Grant>()
/** Providers the user allowed text-only requests to for this app session. */
const sessionText = new Set<number>()

function issue(g: Omit<Grant, 'expires'>): string {
  const now = Date.now()
  for (const [k, v] of grants) if (v.expires < now) grants.delete(k)
  const token = randomBytes(16).toString('hex')
  grants.set(token, { ...g, expires: now + TOKEN_TTL })
  return token
}

/** Locality from the URL itself; a stored "local" is only honoured for LAN hosts the user confirmed. */
function localityFor(kind: ConsentRequest['kind'], baseUrl: string, stored: Locality): { locality: Locality; host: string } {
  const c = classifyEndpoint(kind, baseUrl)
  if (c.error) throw new Error(c.error)
  return { locality: localityOf(c.scope, stored === 'local'), host: c.host }
}

/** Opt-in fields listed under "Not sent" unless the request enables them, then what is never sent at all. */
const OPTIONAL = [FIELD_LABELS.gps, FIELD_LABELS.place, FIELD_LABELS.people, FIELD_LABELS.filename]
const NEVER_SENT = ['File paths and folder names', 'Face crops or face data', 'Your catalog or other providers’ API keys']

function consentDetail(r: ConsentRequest, host: string, locality: Locality): string {
  const sent: string[] = []
  if (r.image) sent.push(`${r.photoCount} ${r.photoCount === 1 ? 'photo' : 'photos'} as JPEG ≤ ${r.image.maxEdge} px with all embedded metadata removed`)
  for (const f of r.fields) sent.push(f)
  for (const e of r.extra) sent.push(e)
  const notSent = [...OPTIONAL.filter((f) => !r.fields.includes(f) && !r.extra.some((e) => e.startsWith(f))), ...NEVER_SENT]
  return [
    `Provider: ${r.providerName} (${locality === 'cloud' ? 'cloud' : 'local'} · ${host})`,
    `Purpose: ${r.purposeLabel}`,
    `Requests: ${r.requests}`,
    '',
    'Will be sent:',
    ...sent.map((s) => `• ${s}`),
    '',
    'Not sent:',
    ...notSent.map((s) => `• ${s}`),
    '',
    'Every request is recorded in Settings › AI Providers › Egress log.'
  ].join('\n')
}

async function consent(r: ConsentRequest): Promise<ConsentResult> {
  if (isOffline()) throw new OfflineError()
  const { locality, host } = localityFor(r.kind, r.baseUrl, r.locality)
  const textOnly = r.image === null
  const grant = (mode: ConsentResult['mode'], confirmedLocalImages = false): ConsentResult => ({
    granted: true,
    token: issue({ providerId: r.providerId, purpose: r.purpose, locality, remaining: r.requests, maxImages: textOnly ? 0 : 1 }),
    mode,
    confirmedLocalImages
  })
  if (locality === 'local' && (textOnly || r.localImagesConfirmed)) return grant('not_required')
  if (locality === 'cloud' && textOnly && sessionText.has(r.providerId)) return grant('session')

  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const what = textOnly ? 'text' : `${r.photoCount} ${r.photoCount === 1 ? 'photo' : 'photos'}`
  const opts: Electron.MessageBoxOptions = {
    type: locality === 'cloud' ? 'warning' : 'question',
    message: locality === 'cloud' ? `Send ${what} to ${r.providerName}?` : `Send photos to the local provider ${r.providerName}?`,
    detail:
      locality === 'cloud'
        ? consentDetail(r, host, locality)
        : `${consentDetail(r, host, locality)}\n\nThis endpoint is on your computer or local network. You’ll only be asked once for this provider.`,
    buttons: ['Send', 'Cancel'],
    defaultId: locality === 'cloud' ? 1 : 0,
    cancelId: 1,
    noLink: true,
    ...(locality === 'cloud' && textOnly ? { checkboxLabel: `Allow text-only requests to ${r.providerName} for this session`, checkboxChecked: false } : {})
  }
  const res = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  if (res.response !== 0) return { granted: false, token: null, mode: 'denied', confirmedLocalImages: false }
  if (locality === 'local') return grant('local_first_use', true)
  if (textOnly && res.checkboxChecked) sessionText.add(r.providerId)
  return grant('per_request')
}

function checkGrant(c: LlmCall, locality: Locality): void {
  const g = grants.get(c.token)
  if (!g || g.expires < Date.now()) throw new Error('Consent expired; run the action again')
  if (g.providerId !== c.provider.id || g.purpose !== c.purpose || g.locality !== locality) throw new Error('Consent does not cover this request')
  if (c.chat.images.length > g.maxImages) throw new Error('Consent does not cover sending images')
  if (--g.remaining <= 0) grants.delete(c.token)
}

const scrub = (msg: string, secret: string | null) => (secret && secret.length >= 6 ? msg.split(secret).join('[key]') : msg)

async function request(c: LlmCall, ctx: HandlerCtx): Promise<LlmCallResult> {
  if (isOffline()) throw new OfflineError()
  const { locality, host } = localityFor(c.provider.kind, c.provider.baseUrl, c.provider.locality)
  checkGrant(c, locality)
  const key = c.provider.secret?.length ? await openSecret(Buffer.from(c.provider.secret)) : null
  try {
    const req = buildRequest(c.provider, c.chat, key)
    const url = new URL(req.url)
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(c.provider.params.timeoutSec * 1000)])
    const init = { method: 'POST', headers: req.headers, body: req.body, signal }
    const started = Date.now()
    let res: Response
    if (url.protocol === 'https:') {
      allowHost(host)
      res = await gatewayFetch(req.url, { ...init, purpose: `llm:${c.purpose}` })
    } else {
      if (locality !== 'local') throw new Error('Plain HTTP is only allowed for local endpoints')
      res = await gatewayFetchRaw(req.url, init)
    }
    const raw = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(raw)
    } catch {
      json = null
    }
    if (!res.ok) throw new ProviderError(parseError(res.status, json))
    return { text: parseResponse(c.provider.kind, json), bytesSent: Buffer.byteLength(req.body), latencyMs: Date.now() - started }
  } catch (err) {
    const msg = err instanceof Error ? (err.name === 'TimeoutError' ? `Timed out after ${c.provider.params.timeoutSec} s` : err.message) : String(err)
    log.warn('llm request failed', { provider: c.provider.id, purpose: c.purpose, err: scrub(msg, key) })
    throw new Error(scrub(msg, key))
  }
}

/** Looks for OpenAI-compatible runtimes on their default loopback ports (explicit user click only). */
async function probe(): Promise<ProbeResult[]> {
  if (isOffline()) throw new OfflineError()
  const found = await Promise.all(
    LOCAL_PRESETS.map(async (p): Promise<ProbeResult | null> => {
      try {
        const res = await gatewayFetchRaw(`${p.baseUrl}/models`, { signal: AbortSignal.timeout(1500) })
        if (!res.ok) return null
        return { name: p.name, baseUrl: p.baseUrl, models: parseModels(await res.json()) }
      } catch {
        return null
      }
    })
  )
  return found.filter((f): f is ProbeResult => f !== null)
}

export const llmMainHandlers = {
  'main.llm.consent': (r: ConsentRequest) => consent(r),
  'main.llm.request': (c: LlmCall, ctx: HandlerCtx) => request(c, ctx),
  'main.llm.probe': () => probe()
}
