import { describe, expect, it } from 'vitest'
import { ProviderParamsSchema, PayloadFieldsSchema, type ProviderKind } from '../src/shared/contract/llm'
import { classifyEndpoint, hostScope, localityOf } from '../src/core/llm/locality'
import { buildRequest, extractJson, parseError, parseModels, parseReply, type ChatRequest } from '../src/core/llm/adapters'
import { buildContext, redactText, type PhotoFacts } from '../src/core/llm/redact'
import { parseRewriteAnswer, parseTagsAnswer, rewritePrompt, tagsPrompt } from '../src/core/llm/prompts'

describe('provider locality classification', () => {
  it.each([
    ['localhost', 'loopback'],
    ['LOCALHOST.', 'loopback'],
    ['api.localhost', 'loopback'],
    ['127.0.0.1', 'loopback'],
    ['127.12.0.9', 'loopback'],
    ['0.0.0.0', 'loopback'],
    ['[::1]', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['10.0.0.5', 'lan'],
    ['172.16.4.1', 'lan'],
    ['172.31.255.255', 'lan'],
    ['192.168.1.20', 'lan'],
    ['169.254.10.10', 'lan'],
    ['fd12:3456::1', 'lan'],
    ['fe80::1', 'lan'],
    ['gpu-box.local', 'lan'],
    ['::ffff:c0a8:0101', 'lan'],
    ['172.32.0.1', 'cloud'],
    ['8.8.8.8', 'cloud'],
    ['api.openai.com', 'cloud'],
    ['localhost.evil.com', 'cloud'],
    ['127.0.0.1.nip.io', 'cloud'],
    ['2606:4700::1111', 'cloud'],
    ['999.1.1.1', 'cloud']
  ])('%s → %s', (host, scope) => {
    expect(hostScope(host)).toBe(scope)
  })

  it('classifies endpoints with defaults and policy', () => {
    expect(classifyEndpoint('openai', null)).toMatchObject({ scope: 'cloud', host: 'api.openai.com', baseUrl: 'https://api.openai.com/v1' })
    expect(classifyEndpoint('openai_compatible', 'http://localhost:11434/v1/')).toMatchObject({ scope: 'loopback', baseUrl: 'http://localhost:11434/v1' })
    expect(classifyEndpoint('openai_compatible', null).error).toMatch(/required/)
    expect(classifyEndpoint('custom', 'http://example.com/v1').error).toMatch(/HTTPS/)
    expect(classifyEndpoint('custom', 'http://192.168.1.9:8000/v1')).toMatchObject({ scope: 'lan' })
    expect(classifyEndpoint('custom', 'https://user:pw@example.com').error).toMatch(/credentials/)
    expect(classifyEndpoint('custom', 'ftp://example.com').error).toBeTruthy()
  })

  it('LAN is local only once confirmed; cloud is never local', () => {
    expect(localityOf('loopback', false)).toBe('local')
    expect(localityOf('lan', false)).toBe('cloud')
    expect(localityOf('lan', true)).toBe('local')
    expect(localityOf('cloud', true)).toBe('cloud')
  })
})

const params = ProviderParamsSchema.parse({ maxTokens: 300, temperature: 0.3 })
const img = { data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), w: 2, h: 2 }
const chat: ChatRequest = { system: 'SYS', text: 'Describe', images: [img], json: true }
const cfg = (kind: ProviderKind, baseUrl: string) => ({ kind, baseUrl, model: 'm-1', params })
const body = (b: string): Record<string, unknown> => JSON.parse(b) as Record<string, unknown>

describe('request builders (no network)', () => {
  it('OpenAI chat completions', () => {
    const r = buildRequest(cfg('openai', 'https://api.openai.com/v1'), chat, 'sk-test')
    expect(r.url).toBe('https://api.openai.com/v1/chat/completions')
    expect(r.headers.Authorization).toBe('Bearer sk-test')
    const b = body(r.body)
    expect(b).toMatchObject({ model: 'm-1', max_completion_tokens: 300, temperature: 0.3, response_format: { type: 'json_object' }, stream: false })
    expect(b.messages).toEqual([
      { role: 'system', content: 'SYS' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Describe' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==' } }
        ]
      }
    ])
  })

  it('OpenAI-compatible servers: max_tokens, no auth without key, no response_format', () => {
    const r = buildRequest(cfg('openai_compatible', 'http://localhost:11434/v1/'), { ...chat, images: [] }, null)
    expect(r.url).toBe('http://localhost:11434/v1/chat/completions')
    expect(r.headers.Authorization).toBeUndefined()
    const b = body(r.body)
    expect(b.max_tokens).toBe(300)
    expect(b.response_format).toBeUndefined()
    expect(b.messages).toEqual([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'Describe' }
    ])
  })

  it('omits temperature when the provider default is requested', () => {
    const p = { ...cfg('openai', 'https://api.openai.com/v1'), params: { ...params, temperature: null } }
    expect(body(buildRequest(p, chat, 'k').body).temperature).toBeUndefined()
  })

  it('Anthropic Messages', () => {
    const r = buildRequest(cfg('anthropic', 'https://api.anthropic.com/v1'), chat, 'ak')
    expect(r.url).toBe('https://api.anthropic.com/v1/messages')
    expect(r.headers['x-api-key']).toBe('ak')
    expect(r.headers['anthropic-version']).toBe('2023-06-01')
    expect(r.headers.Authorization).toBeUndefined()
    expect(body(r.body)).toEqual({
      model: 'm-1',
      max_tokens: 300,
      system: 'SYS',
      temperature: 0.3,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/2Q==' } },
            { type: 'text', text: 'Describe' }
          ]
        }
      ]
    })
  })

  it('Gemini generateContent', () => {
    const r = buildRequest({ ...cfg('google', 'https://generativelanguage.googleapis.com/v1beta'), model: 'models/gemini-2.0-flash' }, chat, 'gk')
    expect(r.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent')
    expect(r.headers['x-goog-api-key']).toBe('gk')
    expect(r.url).not.toContain('gk')
    expect(body(r.body)).toEqual({
      systemInstruction: { parts: [{ text: 'SYS' }] },
      contents: [{ role: 'user', parts: [{ text: 'Describe' }, { inline_data: { mime_type: 'image/jpeg', data: '/9j/2Q==' } }] }],
      generationConfig: { maxOutputTokens: 300, temperature: 0.3, responseMimeType: 'application/json' }
    })
  })

  it('custom endpoints use the configured key header', () => {
    const p = { ...cfg('custom', 'https://llm.example.com/openai'), params: { ...params, authHeader: 'api-key' } }
    const r = buildRequest(p, chat, 'secret')
    expect(r.url).toBe('https://llm.example.com/openai/chat/completions')
    expect(r.headers['api-key']).toBe('secret')
    expect(r.headers.Authorization).toBeUndefined()
    expect(buildRequest({ ...p, params: { ...params, authHeader: 'Authorization' } }, chat, 'secret').headers.Authorization).toBe('Bearer secret')
  })

  it('never puts the key in the body', () => {
    for (const k of ['openai', 'anthropic', 'google', 'openai_compatible', 'custom'] as const) {
      expect(buildRequest(cfg(k, 'https://x.example/v1'), chat, 'KEY-123456').body).not.toContain('KEY-123456')
    }
  })
})

describe('response parsing', () => {
  const text = (kind: ProviderKind, json: unknown) => parseReply(kind, json).text
  it('extracts text per provider kind', () => {
    expect(text('openai', { choices: [{ message: { content: ' A cat. ' } }] })).toBe('A cat.')
    expect(text('openai_compatible', { choices: [{ message: { content: [{ type: 'text', text: 'Hi' }] } }] })).toBe('Hi')
    expect(
      text('anthropic', {
        content: [
          { type: 'text', text: 'A' },
          { type: 'text', text: 'B' }
        ]
      })
    ).toBe('AB')
    expect(text('google', { candidates: [{ content: { parts: [{ text: 'G' }] } }] })).toBe('G')
  })
  it('reports refusals, blocks, empty and malformed answers', () => {
    expect(() => parseReply('openai', { choices: [{ message: { content: null, refusal: 'no' } }] })).toThrow(/refused/)
    expect(() => parseReply('google', { promptFeedback: { blockReason: 'SAFETY' } })).toThrow(/SAFETY/)
    expect(() => parseReply('anthropic', { content: [] })).toThrow(/empty/)
    expect(() => parseReply('openai', { nope: 1 })).toThrow()
  })
  it('formats errors and model lists', () => {
    expect(parseError(401, { error: { message: 'Invalid key' } })).toBe('HTTP 401 — Invalid key — check the API key')
    expect(parseError(500, null)).toBe('HTTP 500')
    expect(parseModels({ data: [{ id: 'llava' }, { id: 'qwen2.5vl' }] })).toEqual(['llava', 'qwen2.5vl'])
    expect(parseModels({})).toEqual([])
  })
  it('extracts JSON from fenced or chatty answers', () => {
    expect(extractJson('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('Result: {"a":{"b":2}} done')).toEqual({ a: { b: 2 } })
    expect(() => extractJson('no json')).toThrow()
  })
})

const facts = (over: Partial<PhotoFacts> = {}): PhotoFacts => ({
  taken: Date.UTC(2025, 4, 17, 14, 30),
  camera: 'Hasselblad 500 EL/M',
  tags: ['Italy', 'Alice Smith', 'Crew'],
  title: 'Alice Smith in Florence',
  caption: 'Shot from /Users/ck/Pictures/2025/IMG_1.jpg at 43.7776, 11.2678 — mail alice@example.com',
  city: 'Florence',
  admin1: 'Tuscany',
  country: 'Italy',
  lat: 43.777612,
  lon: 11.267801,
  people: ['Alice Smith'],
  filename: '/Users/ck/Pictures/IMG_1.jpg',
  ...over
})

describe('payload redaction', () => {
  it('defaults: month date, camera, tags, text — no GPS, place, people, file names', () => {
    const c = buildContext(facts(), PayloadFieldsSchema.parse({}), ['Bob Jones'])
    const text = c.lines.join('\n')
    expect(c.sent.sort()).toEqual(['camera', 'date', 'tags', 'text'])
    expect(text).toContain('Date: 2025-05')
    expect(text).not.toContain('2025-05-17')
    expect(text).not.toContain('14:30')
    expect(text).toContain('Camera: Hasselblad 500 EL/M')
    expect(text).toContain('Tags: Italy, Crew')
    expect(text).not.toMatch(/Alice/)
    expect(text).toContain('Title: [person] in Florence')
    expect(text).not.toContain('/Users')
    expect(text).not.toContain('IMG_1')
    expect(text).not.toContain('43.77')
    expect(text).not.toContain('alice@example.com')
    expect(text).not.toMatch(/Place:|GPS:|People:|File name:/)
  })

  it('sends opt-in fields only when toggled, never folders', () => {
    const c = buildContext(facts(), PayloadFieldsSchema.parse({ gps: true, place: true, people: true, filename: true }))
    const text = c.lines.join('\n')
    expect(c.sent).toEqual(expect.arrayContaining(['gps', 'place', 'people', 'filename']))
    expect(text).toContain('GPS: 43.7776, 11.2678')
    expect(text).toContain('Place: Florence, Tuscany, Italy')
    expect(text).toContain('People: Alice Smith')
    expect(text).toContain('Title: Alice Smith in Florence')
    expect(text).toContain('File name: IMG_1.jpg')
    expect(text).not.toContain('/Users')
  })

  it('sends nothing when every field is off', () => {
    const off = PayloadFieldsSchema.parse({ date: false, camera: false, tags: false, text: false })
    expect(buildContext(facts(), off)).toEqual({ lines: [], sent: [] })
  })

  it('scrubs paths, e-mails, coordinates and names in free text', () => {
    expect(redactText('C:\\Users\\ck\\a.jpg and \\\\nas\\photos\\x and ~/Pictures/y', { maskNames: [], gps: false })).toBe('[path] and [path] and [path]')
    expect(redactText('at -33.8688, 151.2093', { maskNames: [], gps: false })).toBe('at [location]')
    expect(redactText('at -33.8688, 151.2093', { maskNames: [], gps: true })).toBe('at -33.8688, 151.2093')
    expect(redactText('Ann and Anna, annual', { maskNames: ['Ann'], gps: false })).toBe('[person] and Anna, annual')
    expect(redactText('Zoë (Zoë)', { maskNames: ['Zoë'], gps: false })).toBe('[person] ([person])')
    expect(redactText('a+b@x.co', { maskNames: [], gps: false })).toBe('[email]')
  })
})

describe('prompt answers', () => {
  it('suggest-tags maps only onto the existing vocabulary', () => {
    const vocab = ['Beach', 'Sunset', 'Dog']
    const p = tagsPrompt(img, ['Date: 2025-05'], vocab, 3)
    expect(p.text).toContain('Beach\nSunset\nDog')
    expect(p.json).toBe(true)
    const out = parseTagsAnswer('{"tags":[{"name":"sunset","confidence":0.9},{"name":"Volcano","confidence":0.99},"Dog","Beach","Sunset"]}', vocab, 2)
    expect(out).toEqual([
      { name: 'Sunset', confidence: 0.9 },
      { name: 'Dog', confidence: 0.6 }
    ])
  })
  it('rewrite-search splits filters from free text; attaches photos only when given', () => {
    const p = rewritePrompt('beach photos from last summer', { tags: ['Beach'], places: ['Italy'], people: [] }, '2026-11-14')
    expect(p.images).toEqual([])
    expect(p.text).toContain('tag: Beach')
    expect(p.text).toContain('place: Italy')
    expect(p.text).not.toContain('person:')
    expect(rewritePrompt('like these', { tags: [], places: [], people: [] }, '2026-11-14', [img]).images).toHaveLength(1)
    expect(parseRewriteAnswer('{"filters":"tag:Beach\\ndate:2026-06-01..2026-08-31","text":"kids building sandcastles","explanation":"Summer 2026"}')).toEqual({
      query: 'tag:Beach date:2026-06-01..2026-08-31 kids building sandcastles',
      filters: 'tag:Beach date:2026-06-01..2026-08-31',
      text: 'kids building sandcastles',
      explanation: 'Summer 2026'
    })
    // Older single-line answers still parse (everything lands in the filters string; routing splits it later).
    expect(parseRewriteAnswer('{"query":"tag:Beach sunset"}')).toMatchObject({ filters: 'tag:Beach sunset', text: '' })
    expect(() => parseRewriteAnswer('{"query":"  "}')).toThrow()
  })
})
