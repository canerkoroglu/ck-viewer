import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkGrant, consentDetail, issueGrant, localityFor, scrubSecret } from '../src/main/llm-consent'
import type { ConsentRequest } from '../src/core/llm/wire'

const req = (over: Partial<ConsentRequest> = {}): ConsentRequest => ({
  providerId: 1,
  providerName: 'OpenAI',
  kind: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  locality: 'cloud',
  purpose: 'describe',
  purposeLabel: 'Describe photos',
  requests: 2,
  photoCount: 2,
  image: { maxEdge: 1024, perRequest: 1 },
  fields: ['Camera model'],
  extra: [],
  localImagesConfirmed: false,
  ...over
})

afterEach(() => vi.useRealTimers())

describe('LLM consent tokens', () => {
  const scope = { providerId: 1, purpose: 'describe' as const, locality: 'cloud' as const }

  it('cover exactly their provider, purpose and locality', () => {
    const t = issueGrant({ ...scope, remaining: 10, maxImages: 1 })
    expect(() => checkGrant(t, { ...scope, providerId: 2, images: 0 })).toThrow('does not cover this request')
    expect(() => checkGrant(t, { ...scope, purpose: 'tags', images: 0 })).toThrow('does not cover this request')
    expect(() => checkGrant(t, { ...scope, locality: 'local', images: 0 })).toThrow('does not cover this request')
    expect(() => checkGrant(t, { ...scope, images: 1 })).not.toThrow()
  })

  it('text-only grants refuse images', () => {
    const t = issueGrant({ ...scope, remaining: 3, maxImages: 0 })
    expect(() => checkGrant(t, { ...scope, images: 1 })).toThrow('does not cover sending images')
  })

  it('are consumed per request', () => {
    const t = issueGrant({ ...scope, remaining: 2, maxImages: 1 })
    checkGrant(t, { ...scope, images: 1 })
    checkGrant(t, { ...scope, images: 1 })
    expect(() => checkGrant(t, { ...scope, images: 1 })).toThrow('Consent expired')
  })

  it('expire after 30 minutes; unknown tokens are rejected', () => {
    vi.useFakeTimers()
    const t = issueGrant({ ...scope, remaining: 5, maxImages: 1 })
    vi.advanceTimersByTime(30 * 60_000 + 1)
    expect(() => checkGrant(t, { ...scope, images: 0 })).toThrow('Consent expired')
    expect(() => checkGrant('forged', { ...scope, images: 0 })).toThrow('Consent expired')
  })
})

describe('locality', () => {
  it('derives locality from the URL; stored "local" is only honoured for LAN hosts', () => {
    expect(localityFor('openai_compatible', 'http://localhost:11434/v1', 'cloud')).toEqual({ locality: 'local', host: 'localhost' })
    expect(localityFor('openai_compatible', 'http://192.168.1.20:8080/v1', 'cloud').locality).toBe('cloud')
    expect(localityFor('openai_compatible', 'http://192.168.1.20:8080/v1', 'local').locality).toBe('local')
    expect(localityFor('openai', 'https://api.openai.com/v1', 'local').locality).toBe('cloud')
    expect(() => localityFor('openai_compatible', 'http://api.example.com/v1', 'cloud')).toThrow('HTTPS')
  })
})

describe('consent dialog text', () => {
  it('lists what is sent and what is not', () => {
    const text = consentDetail(req(), 'api.openai.com', 'cloud')
    expect(text).toContain('Provider: OpenAI (cloud · api.openai.com)')
    expect(text).toContain('• 2 photos as JPEG ≤ 1024 px with all embedded metadata removed')
    expect(text).toContain('• Camera model')
    const notSent = text.slice(text.indexOf('Not sent:'))
    expect(notSent).toContain('• GPS coordinates')
    expect(notSent).toContain('• File paths and folder names')
    expect(notSent).not.toContain('Camera model')
  })

  it('opted-in fields move from "Not sent" to "Will be sent"', () => {
    const text = consentDetail(req({ image: null, fields: ['GPS coordinates'] }), 'api.openai.com', 'cloud')
    expect(text).not.toContain('photos as JPEG')
    expect(text.slice(text.indexOf('Not sent:'))).not.toContain('GPS coordinates')
  })
})

describe('API key scrubbing', () => {
  it('removes the key from error text', () => {
    expect(scrubSecret('401: invalid key sk-abc123456 for org', 'sk-abc123456')).toBe('401: invalid key [key] for org')
    expect(scrubSecret('no key here', null)).toBe('no key here')
    expect(scrubSecret('short abc', 'abc')).toBe('short abc')
  })
})
