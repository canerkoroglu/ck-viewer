import { randomBytes } from 'node:crypto'
import type { Locality } from '@shared/contract/llm'
import { t, type MessageKey } from '@shared/i18n'
import { classifyEndpoint, localityOf } from '../core/llm/locality'
import { fieldLabel, type FieldKey } from '../core/llm/redact'
import type { ConsentRequest, LlmPurpose } from '../core/llm/wire'

/**
 * Pure consent bookkeeping for the LLM gateway (llm.ts; unit-tested in tests/main-llm.test.ts): consent tokens scoped
 * to provider + purpose + locality + request count, the consent dialog text, and API-key scrubbing.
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

/** New consent token valid for 30 minutes and `remaining` requests (expired grants are swept). */
export function issueGrant(g: Omit<Grant, 'expires'>): string {
  const now = Date.now()
  for (const [k, v] of grants) if (v.expires < now) grants.delete(k)
  const token = randomBytes(16).toString('hex')
  grants.set(token, { ...g, expires: now + TOKEN_TTL })
  return token
}

/** Throws unless `token` covers this provider, purpose, locality and image count; consumes one request. */
export function checkGrant(token: string, req: { providerId: number; purpose: LlmPurpose; locality: Locality; images: number }): void {
  const g = grants.get(token)
  if (!g || g.expires < Date.now()) throw new Error(t('dialogs.consent.errors.expired'))
  if (g.providerId !== req.providerId || g.purpose !== req.purpose || g.locality !== req.locality) throw new Error(t('dialogs.consent.errors.scope'))
  if (req.images > g.maxImages) throw new Error(t('dialogs.consent.errors.images'))
  if (--g.remaining <= 0) grants.delete(token)
}

/** Locality from the URL itself; a stored "local" is only honoured for LAN hosts the user confirmed. */
export function localityFor(kind: ConsentRequest['kind'], baseUrl: string, stored: Locality): { locality: Locality; host: string } {
  const c = classifyEndpoint(kind, baseUrl)
  if (c.error) throw new Error(c.error)
  return { locality: localityOf(c.scope, stored === 'local'), host: c.host }
}

/** Opt-in fields listed under "Not sent" unless the request enables them, then what is never sent at all. */
const OPTIONAL: FieldKey[] = ['gps', 'place', 'people', 'filename']
const NEVER_SENT: MessageKey[] = ['dialogs.consent.neverSent.paths', 'dialogs.consent.neverSent.faces', 'dialogs.consent.neverSent.keys']

/** Body of the native consent dialog: provider, purpose, what will and will not be sent. */
export function consentDetail(r: ConsentRequest, host: string, locality: Locality): string {
  const sent: string[] = []
  if (r.image) sent.push(t('dialogs.consent.images', { count: r.photoCount, maxEdge: r.image.maxEdge }))
  for (const f of r.fields) sent.push(f)
  for (const e of r.extra) sent.push(e)
  const notSent = [...OPTIONAL.map(fieldLabel).filter((f) => !r.fields.includes(f) && !r.extra.some((e) => e.startsWith(f))), ...NEVER_SENT.map((k) => t(k))]
  return [
    t('dialogs.consent.provider', { name: r.providerName, locality, host }),
    t('dialogs.consent.purpose', { purpose: r.purposeLabel }),
    t('dialogs.consent.requests', { count: r.requests }),
    '',
    t('dialogs.consent.willBeSent'),
    ...sent.map((s) => `• ${s}`),
    '',
    t('dialogs.consent.notSent'),
    ...notSent.map((s) => `• ${s}`),
    '',
    t('dialogs.consent.egressNote')
  ].join('\n')
}

/** Removes the API key from error text (keys shorter than 6 chars are not scrubbed: too likely to hit normal words). */
export const scrubSecret = (msg: string, secret: string | null): string => (secret && secret.length >= 6 ? msg.split(secret).join('[key]') : msg)
