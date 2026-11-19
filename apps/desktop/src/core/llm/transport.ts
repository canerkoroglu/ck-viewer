import { RpcError } from '@shared/rpc'
import { core } from '../ctx'
import type { ChatRequest } from './adapters'
import { egress } from './egress'
import { confirmLocalImages, requireRow, type Provider } from './providers'
import { fieldLabel, type FieldKey } from './redact'
import type { ConsentRequest, ConsentResult, LlmCallResult, LlmPurpose } from './wire'

/** Offline gate, consent dialog (via Main) and the request transport (Main holds keys and network). */

export const IMAGE_EDGE = 1024

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export async function ensureOnline(): Promise<void> {
  if (await core.main.call<boolean>('main.isOffline', {})) {
    throw new RpcError('UNAVAILABLE', 'Offline mode is on. Turn it off in Settings › Privacy to use AI providers.')
  }
}

export async function askConsent(
  p: Provider,
  purpose: LlmPurpose,
  purposeLabel: string,
  /** `images`: images per request (0 = text only), each at most `maxEdge` px (default IMAGE_EDGE). */
  n: { requests: number; photos: number; images: number; maxEdge?: number },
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
    image: n.images > 0 ? { maxEdge: n.maxEdge ?? IMAGE_EDGE, perRequest: n.images } : null,
    fields: fields.map(fieldLabel),
    extra,
    localImagesConfirmed: p.params.localImagesConfirmed
  }
  let r: ConsentResult
  try {
    r = await core.main.call<ConsentResult>('main.llm.consent', req)
  } catch (e) {
    // No consent dialog → nothing is sent; logged as blocked and surfaced to the caller.
    egress(p, purpose, n.photos, fields, 0, 'denied', `blocked: ${errText(e)}`)
    throw new RpcError('UNAVAILABLE', errText(e))
  }
  if (!r.granted) egress(p, purpose, n.photos, fields, 0, 'denied', 'denied by user')
  if (r.confirmedLocalImages) confirmLocalImages(p)
  return r
}

/** `signal` aborts the request in main (its fetch) as well as the wait here. */
export async function call(p: Provider, token: string, purpose: LlmPurpose, chat: ChatRequest, signal?: AbortSignal): Promise<LlmCallResult> {
  const row = requireRow(p.row.id)
  return core.main.call<LlmCallResult>(
    'main.llm.request',
    {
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
    },
    { signal }
  )
}
