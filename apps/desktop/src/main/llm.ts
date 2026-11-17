import { BrowserWindow, dialog } from 'electron'
import { t } from '@shared/i18n'
import type { HandlerCtx } from '@shared/rpc'
import { allowHost, gatewayFetch, gatewayFetchRaw, isOffline } from './net'
import { OfflineError } from './gateway'
import { openSecret } from './secrets'
import { checkGrant, consentDetail, issueGrant, localityFor, scrubSecret } from './llm-consent'
import { log } from '../node/log'
import { buildRequest, parseError, parseModels, parseReply, responseModel, ProviderError } from '../core/llm/adapters'
import { LOCAL_PRESETS } from '../core/llm/locality'
import type { ConsentRequest, ConsentResult, LlmCall, LlmCallResult, ProbeResult } from '../core/llm/wire'

/**
 * LLM gateway in main (AI_ARCHITECTURE §6, SYSTEM_ARCHITECTURE §4.4). Consent is a native dialog shown here (a
 * compromised renderer can't fake it) and yields a short-lived consent token; requests must present a token whose
 * scope covers them (llm-consent.ts). API keys are decrypted only here. Offline mode blocks everything; HTTPS goes
 * through the NetGateway (allowlist + egress log), plain HTTP only to loopback/LAN endpoints.
 */

/** Providers the user allowed text-only requests to for this app session. */
const sessionText = new Set<number>()

async function consent(r: ConsentRequest): Promise<ConsentResult> {
  if (isOffline()) throw new OfflineError()
  const { locality, host } = localityFor(r.kind, r.baseUrl, r.locality)
  const textOnly = r.image === null
  const grant = (mode: ConsentResult['mode'], confirmedLocalImages = false): ConsentResult => ({
    granted: true,
    token: issueGrant({ providerId: r.providerId, purpose: r.purpose, locality, remaining: r.requests, maxImages: r.image?.perRequest ?? 0 }),
    mode,
    confirmedLocalImages
  })
  if (locality === 'local' && (textOnly || r.localImagesConfirmed)) return grant('not_required')
  if (locality === 'cloud' && textOnly && sessionText.has(r.providerId)) return grant('session')

  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const provider = r.providerName
  const opts: Electron.MessageBoxOptions = {
    type: locality === 'cloud' ? 'warning' : 'question',
    message:
      locality !== 'cloud'
        ? t('dialogs.consent.sendLocal', { provider })
        : textOnly
          ? t('dialogs.consent.sendTextCloud', { provider })
          : t('dialogs.consent.sendPhotosCloud', { count: r.photoCount, provider }),
    detail: locality === 'cloud' ? consentDetail(r, host, locality) : `${consentDetail(r, host, locality)}\n\n${t('dialogs.consent.localNote')}`,
    buttons: [t('dialogs.consent.send'), t('common.cancel')],
    defaultId: locality === 'cloud' ? 1 : 0,
    cancelId: 1,
    noLink: true,
    ...(locality === 'cloud' && textOnly ? { checkboxLabel: t('dialogs.consent.allowSession', { provider }), checkboxChecked: false } : {})
  }
  const res = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  if (res.response !== 0) return { granted: false, token: null, mode: 'denied', confirmedLocalImages: false }
  if (locality === 'local') return grant('local_first_use', true)
  if (textOnly && res.checkboxChecked) sessionText.add(r.providerId)
  return grant('per_request')
}

async function request(c: LlmCall, ctx: HandlerCtx): Promise<LlmCallResult> {
  if (isOffline()) throw new OfflineError()
  const { locality, host } = localityFor(c.provider.kind, c.provider.baseUrl, c.provider.locality)
  checkGrant(c.token, { providerId: c.provider.id, purpose: c.purpose, locality, images: c.chat.images.length })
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
      if (locality !== 'local') throw new Error(t('dialogs.llm.plainHttp'))
      res = await gatewayFetchRaw(req.url, init)
    }
    const raw = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(raw)
    } catch {
      json = null // non-JSON body (proxy error page, plain text): parseError/parseReply handle null
    }
    if (!res.ok) throw new ProviderError(parseError(res.status, json))
    const reply = parseReply(c.provider.kind, json)
    return {
      text: reply.text,
      toolCalls: reply.toolCalls,
      model: responseModel(c.provider.kind, json),
      bytesSent: Buffer.byteLength(req.body),
      latencyMs: Date.now() - started
    }
  } catch (err) {
    const msg =
      err instanceof Error ? (err.name === 'TimeoutError' ? t('dialogs.llm.timedOut', { seconds: c.provider.params.timeoutSec }) : err.message) : String(err)
    log.warn('llm request failed', { provider: c.provider.id, purpose: c.purpose, err: scrubSecret(msg, key) })
    // oxlint-disable-next-line preserve-caught-error -- the original error may carry the API key; only the scrubbed text leaves main
    throw new Error(scrubSecret(msg, key))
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
        return null // nothing listening on this preset's port (the common case)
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
