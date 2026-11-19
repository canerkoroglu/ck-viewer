import Database from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { PayloadFieldsSchema, ProviderParamsSchema, type PayloadFields, type ProviderKind } from '../src/shared/contract/llm'
import { routeSearch } from '../src/shared/search-route'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { buildRequest, parseReply, responseModel, type ChatRequest } from '../src/core/llm/adapters'
import { LIBRARY_TOOLS, buildQuery, runTool, type ToolContext } from '../src/core/llm/library-tools'
import { normalizeConversation } from '../src/core/llm/ask'
import { collectionStats } from '../src/core/llm/summaries'

/** LLM-05 tool calling: provider wire mapping, library tools on an in-memory catalog, payload policy, SRCH-06 routing. */

const params = ProviderParamsSchema.parse({ maxTokens: 500, temperature: null })
const cfg = (kind: ProviderKind) => ({ kind, baseUrl: 'https://llm.example/v1', model: 'm-1', params })
const body = (b: string): Record<string, unknown> => JSON.parse(b) as Record<string, unknown>

const chat: ChatRequest = {
  system: 'SYS',
  text: 'How many beach photos?',
  images: [],
  json: false,
  tools: [LIBRARY_TOOLS[0]],
  toolChoice: 'auto',
  turns: [
    { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'search_photos', args: { query: 'tag:Beach' }, signature: 'sig' }] },
    { role: 'tool', results: [{ id: 'c1', name: 'search_photos', content: '{"count":2}' }] },
    { role: 'assistant', text: 'You have 2.', toolCalls: [] },
    { role: 'user', text: 'Show them' }
  ]
}

describe('tool calling on the wire (no network)', () => {
  it('OpenAI and OpenAI-compatible: function tools, assistant tool_calls, tool messages', () => {
    for (const kind of ['openai', 'openai_compatible', 'custom'] as const) {
      const b = body(buildRequest(cfg(kind), chat, 'k').body)
      expect(b.tools).toEqual([
        { type: 'function', function: { name: 'search_photos', description: LIBRARY_TOOLS[0].description, parameters: LIBRARY_TOOLS[0].parameters } }
      ])
      expect(b.tool_choice).toBeUndefined()
      expect(b.messages).toEqual([
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'How many beach photos?' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_photos', arguments: '{"query":"tag:Beach"}' } }]
        },
        { role: 'tool', tool_call_id: 'c1', content: '{"count":2}' },
        { role: 'assistant', content: 'You have 2.' },
        { role: 'user', content: 'Show them' }
      ])
    }
    expect(body(buildRequest(cfg('openai'), { ...chat, toolChoice: 'none' }, 'k').body).tool_choice).toBe('none')
    expect(
      parseReply('openai', {
        model: 'gpt-x-2026',
        choices: [
          { message: { content: null, tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'count_by', arguments: '{"field":"year"}' } }] } }
        ]
      })
    ).toEqual({ text: '', toolCalls: [{ id: 'call_9', name: 'count_by', args: { field: 'year' } }] })
    // Local servers sometimes send arguments as an object, or malformed JSON.
    expect(
      parseReply('openai_compatible', {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [{ function: { name: 'list_tags', arguments: { limit: 5 } } }, { function: { name: 'list_people', arguments: '{oops' } }]
            }
          }
        ]
      }).toolCalls
    ).toEqual([
      { id: 'call_0', name: 'list_tags', args: { limit: 5 } },
      { id: 'call_1', name: 'list_people', args: {}, invalidArgs: true }
    ])
    expect(responseModel('openai', { model: 'gpt-x-2026' })).toBe('gpt-x-2026')
  })

  it('Anthropic: input_schema tools, tool_use blocks, tool_result in a user turn', () => {
    const b = body(buildRequest(cfg('anthropic'), chat, 'k').body)
    expect(b.tools).toEqual([{ name: 'search_photos', description: LIBRARY_TOOLS[0].description, input_schema: LIBRARY_TOOLS[0].parameters }])
    expect(b.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'How many beach photos?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'search_photos', input: { query: 'tag:Beach' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"count":2}' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'You have 2.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Show them' }] }
    ])
    expect(body(buildRequest(cfg('anthropic'), { ...chat, toolChoice: 'none' }, 'k').body).tool_choice).toEqual({ type: 'none' })
    expect(
      parseReply('anthropic', {
        model: 'claude-x',
        content: [
          { type: 'text', text: 'Let me check.' },
          { type: 'tool_use', id: 'toolu_1', name: 'list_events', input: { year: 2024 } }
        ]
      })
    ).toEqual({ text: 'Let me check.', toolCalls: [{ id: 'toolu_1', name: 'list_events', args: { year: 2024 } }] })
  })

  it('Gemini: functionDeclarations, functionCall with thought signature, functionResponse objects', () => {
    const b = body(buildRequest(cfg('google'), chat, 'k').body)
    expect(b.tools).toEqual([
      { functionDeclarations: [{ name: 'search_photos', description: LIBRARY_TOOLS[0].description, parameters: LIBRARY_TOOLS[0].parameters }] }
    ])
    expect(b.toolConfig).toEqual({ functionCallingConfig: { mode: 'AUTO' } })
    expect(b.contents).toEqual([
      { role: 'user', parts: [{ text: 'How many beach photos?' }] },
      { role: 'model', parts: [{ functionCall: { name: 'search_photos', args: { query: 'tag:Beach' } }, thoughtSignature: 'sig' }] },
      { role: 'user', parts: [{ functionResponse: { name: 'search_photos', response: { count: 2 } } }] },
      { role: 'model', parts: [{ text: 'You have 2.' }] },
      { role: 'user', parts: [{ text: 'Show them' }] }
    ])
    // Gemini rejects JSON-Schema keywords outside its OpenAPI subset.
    expect(JSON.stringify(b.tools)).not.toContain('additionalProperties')
    expect(
      parseReply('google', {
        modelVersion: 'gemini-x-001',
        candidates: [
          {
            content: {
              parts: [
                { text: 'thinking', thought: true },
                { functionCall: { name: 'list_places', args: {} }, thoughtSignature: 'abc' }
              ]
            }
          }
        ]
      })
    ).toEqual({ text: '', toolCalls: [{ id: 'call_0', name: 'list_places', args: {}, signature: 'abc' }] })
    expect(responseModel('google', { modelVersion: 'gemini-x-001' })).toBe('gemini-x-001')
  })

  it('no tools → no tool fields in any request', () => {
    const plain: ChatRequest = { system: 'S', text: 'T', images: [], json: false }
    for (const kind of ['openai', 'anthropic', 'google'] as const) {
      const b = body(buildRequest(cfg(kind), plain, 'k').body)
      expect(b.tools).toBeUndefined()
      expect(b.toolConfig).toBeUndefined()
    }
  })
})

// --- In-memory catalog -------------------------------------------------------------------------------------

const APP = join(__dirname, '..')
let seq = 0

function setup(): void {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const dir = join(APP, 'migrations')
  const names = readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.startsWith('9999_'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))))
  core.sql = new Sql(db)
  core.sql.q(`INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/Users/ck/Pictures', 'Library', 0)`).run()
  core.sql.q(`INSERT INTO folders(id, root_id, rel_path, name) VALUES (1, 1, '', '')`).run()
}

function photo(p: { name: string; t: number; rating?: number; camera?: string; caption?: string }): number {
  const id = Number(
    core.sql
      .q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, rating, caption) VALUES (?, 'image', 'jpg', 0, 0, ?, ?, ?)`)
      .run(`u${++seq}`, p.t, p.rating ?? 0, p.caption ?? null).lastInsertRowid
  )
  core.sql
    .q(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, ?, 'primary', ?, ?, 'jpg', 100, 0, 0)`)
    .run(id, p.name, p.name.toLowerCase())
  core.sql
    .q(`INSERT INTO photo_metadata(photo_id, camera_make, camera_model, extracted_with, extracted_at) VALUES (?, 'Canon', ?, 'test', 0)`)
    .run(id, p.camera ?? 'EOS R5')
  return id
}

function tag(name: string, ...photos: number[]): number {
  const id = Number(
    core.sql
      .q(`INSERT INTO tags(uuid, name, name_fold, path, kind, created_at) VALUES (?, ?, ?, ?, 'user', 0)`)
      .run(`t${++seq}`, name, name.toLowerCase(), name).lastInsertRowid
  )
  core.sql.q('INSERT INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (?, ?, 0)').run(id, id)
  for (const p of photos) core.sql.q(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', 0)`).run(p, id)
  return id
}

const signal = new AbortController().signal
const ctx = (fields: Partial<PayloadFields> = {}): ToolContext => ({
  fields: PayloadFieldsSchema.parse(fields),
  names: fields.people ? [] : ['Alice Smith'],
  semanticAvailable: false,
  signal
})
const run = async (name: string, args: Record<string, unknown> | null, c = ctx()) => {
  const r = await runTool(name, args, c)
  return { ...r, json: JSON.parse(r.content) as Record<string, unknown> }
}

let beach1 = 0
let beach2 = 0
let snow = 0
let album = 0

describe('library tools on a catalog', () => {
  beforeEach(() => {
    setup()
    beach1 = photo({ name: 'IMG_1.jpg', t: Date.UTC(2024, 6, 3, 12), rating: 5, caption: 'Alice Smith at /Users/ck/Pictures/IMG_1.jpg, 43.7776, 11.2678' })
    beach2 = photo({ name: 'IMG_2.jpg', t: Date.UTC(2024, 7, 9, 12), camera: 'A7 IV' })
    snow = photo({ name: 'IMG_3.jpg', t: Date.UTC(2025, 0, 20, 12) })
    tag('Beach', beach1, beach2)
    tag('Snow', snow)
    tag('Alice Smith', beach1)
    const person = Number(
      core.sql.q(`INSERT INTO people(uuid, name, name_fold, photo_count, created_at, updated_at) VALUES ('pe1', 'Alice Smith', 'alice smith', 1, 0, 0)`).run()
        .lastInsertRowid
    )
    core.sql.q('INSERT INTO photo_people(photo_id, person_id) VALUES (?, ?)').run(beach1, person)
    core.sql.q(`INSERT INTO photo_location(photo_id, lat, lon, source, country_cc, city) VALUES (?, 43.7776, 11.2678, 'exif', 'IT', 'Florence')`).run(beach1)
    album = Number(core.sql.q(`INSERT INTO albums(uuid, kind, name, created_at, updated_at) VALUES ('a1', 'album', 'Winter', 0, 0)`).run().lastInsertRowid)
    core.sql.q('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 1, 0)').run(album, snow)
  })

  it('search_photos: counts, ids, date range and only the allowed fields (defaults strip GPS, places, names, files)', async () => {
    const r = await run('search_photos', { query: 'tag:Beach' })
    expect(r.json.count).toBe(2)
    expect(r.json.ids).toEqual(expect.arrayContaining([beach1, beach2]))
    expect(r.json.dateRange).toEqual({ from: '2024-07', to: '2024-08' })
    const first = (r.json.photos as Record<string, unknown>[]).find((p) => p.id === beach1)!
    expect(first).toMatchObject({ Date: '2024-07', Camera: 'Canon EOS R5', Tags: 'Beach', rating: 5 })
    expect(first.Caption).toBe('[person] at [path] [location]')
    expect(r.content).not.toMatch(/Alice|Florence|Italy|IMG_1|43\.77|\/Users/)
    for (const k of ['Place', 'GPS', 'People', 'File name']) expect(first).not.toHaveProperty(k)
    expect(r.sent).not.toEqual(expect.arrayContaining(['gps']))
    expect(r.sent.some((f) => ['gps', 'place', 'people', 'filename'].includes(f))).toBe(false)
    expect(r.summary).toContain('2 found')
  })

  it('search_photos sends opt-in fields only when allowed', async () => {
    const r = await run('search_photos', { query: 'tag:Beach', limit: 25 }, ctx({ place: true, gps: true, people: true, filename: true }))
    const first = (r.json.photos as Record<string, unknown>[]).find((p) => p.id === beach1)!
    expect(first).toMatchObject({ Place: 'Florence, Italy', GPS: '43.7776, 11.2678', People: 'Alice Smith', 'File name': 'IMG_1.jpg' })
    expect(r.sent).toEqual(expect.arrayContaining(['place', 'gps', 'people', 'filename']))
  })

  it('count_by groups under the payload policy', async () => {
    expect((await run('count_by', { field: 'year' })).json.groups).toEqual([
      { value: '2024', photos: 2 },
      { value: '2025', photos: 1 }
    ])
    const tags = (await run('count_by', { field: 'tag' })).json.groups as { value: string }[]
    expect(tags.map((t) => t.value)).toEqual(['Beach', 'Snow'])
    expect((await run('count_by', { field: 'camera', query: 'year:2024' })).json.groups).toEqual([
      { value: 'A7 IV', photos: 1 },
      { value: 'EOS R5', photos: 1 }
    ])
    expect((await run('count_by', { field: 'country' })).json.error).toMatch(/not shared/)
    expect((await run('count_by', { field: 'person' })).json.error).toMatch(/not shared/)
    expect((await run('count_by', { field: 'country' }, ctx({ place: true }))).json.groups).toEqual([{ value: 'Italy', photos: 1 }])
  })

  it('lists respect the policy; scopes and bad arguments are reported to the model', async () => {
    expect((await run('list_people', {})).json.error).toMatch(/Person names/)
    expect((await run('list_people', {}, ctx({ people: true }))).json.people).toEqual([{ id: expect.any(Number), name: 'Alice Smith', photos: 1 }])
    expect(((await run('list_tags', {})).json.tags as { name: string }[]).map((t) => t.name)).toEqual(['Beach', 'Snow'])
    expect((await run('list_places', {})).json.error).toMatch(/Place names/)
    expect((await run('list_albums', {})).json.albums).toEqual([{ kind: 'album', id: album, name: 'Winter', photos: 1 }])
    expect((await run('search_photos', { in: { kind: 'album', id: album } })).json.count).toBe(1)
    expect((await run('search_photos', { in: { kind: 'album', id: 999 } })).json.error).toMatch(/No album/)
    expect((await run('count_by', { field: 'nope' })).json.error).toMatch(/Invalid arguments/)
    expect((await run('drop_tables', {})).json.error).toMatch(/Unknown tool/)
    expect((await run('constructor', {})).json.error).toMatch(/Unknown tool/)
  })

  it('invalid tool-argument JSON is reported instead of running the tool unfiltered', async () => {
    const reply = parseReply('openai', {
      choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_photos', arguments: '{"query": "tag:Be' } }] } }]
    })
    const c = reply.toolCalls[0]
    expect(c.invalidArgs).toBe(true)
    const r = await runTool(c.name, c.invalidArgs ? null : c.args, ctx())
    expect(JSON.parse(r.content)).toEqual({ error: 'Arguments were not valid JSON' })
    expect(r.open).toBeUndefined()
  })

  it('count_by on chronological fields keeps the newest periods when limited and flags truncation', async () => {
    const r = await run('count_by', { field: 'year', limit: 1 })
    expect(r.json.groups).toEqual([{ value: '2025', photos: 1 }])
    expect(r.json.truncated).toBe(true)
    expect((await run('count_by', { field: 'year', limit: 2 })).json.truncated).toBeUndefined()
  })

  it('list_people / list_tags / list_events count only visible photos and drop empty rows', async () => {
    const ev = Number(
      core.sql
        .q(`INSERT INTO events(kind, title, start_local, end_local, photo_count, created_at) VALUES ('event', 'Winter', ?, ?, 1, 0)`)
        .run(Date.UTC(2025, 0, 20), Date.UTC(2025, 0, 21)).lastInsertRowid
    )
    core.sql.q('UPDATE photos SET event_id = ? WHERE id = ?').run(ev, snow)
    expect(((await run('list_events', {})).json.events as unknown[]).length).toBe(1)
    core.sql.q('UPDATE photos SET hidden = 1 WHERE id IN (?, ?)').run(snow, beach1)
    expect((await run('list_people', {}, ctx({ people: true }))).json.people).toEqual([])
    expect((await run('list_tags', {})).json.tags).toEqual([{ id: expect.any(Number), name: 'Beach', photos: 1 }])
    expect((await run('list_events', {})).json.events).toEqual([])
  })

  it('open_results: explicit ids (unknown dropped, order kept) or a live search', async () => {
    const byIds = await runTool('open_results', { ids: [snow, 424242, beach1], label: 'Picks' }, ctx())
    expect(byIds.open).toEqual({ source: { kind: 'ids', ids: [snow, beach1], label: 'Picks' }, rules: null, search: '', label: 'Picks', count: 2 })
    const byQuery = await runTool('open_results', { query: 'tag:Beach' }, ctx())
    expect(byQuery.open).toMatchObject({ source: { kind: 'builtin', key: 'all' }, rules: null, search: 'tag:Beach', count: 2 })
    const scoped = await runTool('open_results', { in: { kind: 'album', id: album } }, ctx())
    expect(scoped.open).toMatchObject({ source: { kind: 'album', id: album }, label: 'Winter', count: 1 })
  })

  it('collection summaries aggregate without leaking disallowed fields', () => {
    const s = collectionStats([beach1, beach2, snow], PayloadFieldsSchema.parse({}), ['Alice Smith'], { name: 'Trip to Italy', generated: 1 })
    const text = s.lines.join('\n')
    expect(text).toContain('Items: 3')
    expect(text).toContain('Photos per year: 2024 (2), 2025 (1)')
    expect(text).toContain('Top tags: Beach (2), Snow (1)')
    expect(text).not.toMatch(/Alice|Florence|Italy|\/Users|43\.77/)
    expect(s.fields.sort()).toEqual(['camera', 'date', 'tags', 'text'])
  })
})

describe('free-text routing (SRCH-06)', () => {
  it('free text goes to semantic search when available, else stays as keywords; tokens stay filters', () => {
    expect(routeSearch('year:2024 rating:>=4', 'dog on a beach', true)).toEqual({ search: 'year:2024 rating:>=4', semantic: 'dog on a beach' })
    expect(routeSearch('year:2024 rating:>=4', 'dog on a beach', false)).toEqual({ search: 'year:2024 rating:>=4 dog on a beach', semantic: null })
    // Words left in the filter string are free text too; filters alone never become a semantic search.
    expect(routeSearch('tag:"Beach" sunset', '', true)).toEqual({ search: 'tag:"Beach"', semantic: 'sunset' })
    expect(routeSearch('tag:Beach', '', true)).toEqual({ search: 'tag:Beach', semantic: null })
  })

  it('tool searches use a semantic source only when semantic search is available', () => {
    setup()
    const trip = Number(core.sql.q(`INSERT INTO albums(uuid, kind, name, created_at, updated_at) VALUES ('a', 'album', 'Trip', 0, 0)`).run().lastInsertRowid)
    const on = buildQuery({ query: 'year:2024', about: 'red car', in: { kind: 'album', id: trip } }, true)
    expect(on.spec).toMatchObject({ source: { kind: 'semantic', text: 'red car' }, rules: { field: 'album', cmp: 'in', value: [trip] }, text: 'year:2024' })
    expect(on.semantic).toBe(true)
    const off = buildQuery({ query: 'year:2024', about: 'red car', in: { kind: 'album', id: trip } }, false)
    expect(off.spec).toMatchObject({ source: { kind: 'album', id: trip }, text: 'year:2024 red car' })
    expect(off.spec.rules).toBeUndefined()
  })
})

describe('conversation normalisation', () => {
  it('starts with the user and alternates roles', () => {
    expect(
      normalizeConversation([
        { role: 'assistant', text: 'hi' },
        { role: 'user', text: 'a' },
        { role: 'user', text: 'b' },
        { role: 'assistant', text: 'c' },
        { role: 'user', text: 'd' }
      ])
    ).toEqual([
      { role: 'user', text: 'a\n\nb' },
      { role: 'assistant', text: 'c' },
      { role: 'user', text: 'd' }
    ])
  })
})
