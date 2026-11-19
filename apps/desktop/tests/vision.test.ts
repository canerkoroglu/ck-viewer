import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { drainFts } from '../src/core/fts'
import { MODELS, modelVersion } from '../src/core/models'
import { putAnalysis } from '../src/core/photos'
import { compileRule } from '../src/core/rules-sql'
import { enqueue, getTask } from '../src/core/scheduler'
import { setSetting as setCoreSetting } from '../src/core/settings'
import { FLORENCE, florenceFiles, localTexts, promptFor, runNow, storeLocalText, visionStatus } from '../src/core/vision'
import type { FlorenceRunIn, FlorenceRunOut } from '../src/ai/features/florence'

/**
 * On-device captions / OCR pipeline in Core (AI-05/06) against a real catalog schema and an in-memory fake AI
 * process: task writes with provenance, replacement and dismissal rules, FTS indexing of recognised text, `has:text`,
 * on-demand runs. The model files are sparse placeholders of the catalog sizes (installed = present with the right size).
 */

const APP = resolve(__dirname, '..')

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

/** What the fake Florence answers per task prompt (changed by the tests). */
const answers: Record<string, string> = {}
const calls: { photoId: number; task: string; maxTokens: number; w: number }[] = []
let db: Database.Database
const ids: number[] = []

const rows = (photoId: number) =>
  db
    .prepare(
      `SELECT kind, text, lang, origin, model_id, model_version, provider_id, confidence, status FROM ai_descriptions WHERE photo_id = ? ORDER BY kind, id`
    )
    .all(photoId) as Record<string, unknown>[]
const count = (rule: Parameters<typeof compileRule>[0]) => {
  const c = compileRule(rule)
  return db
    .prepare<unknown[], number>(`SELECT count(*) FROM photos p WHERE ${c.sql}`)
    .pluck()
    .get(...c.params)
}
const fts = (q: string) => db.prepare<[string], number>('SELECT rowid FROM photos_fts WHERE photos_fts MATCH ? ORDER BY rowid').pluck().all(q)
const setSetting = (k: string, v: unknown) =>
  db.prepare('INSERT INTO settings(key, value, updated_at) VALUES (?,?,0) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v))
const runTask = (name: string, list: number[]) => getTask(name)!.run(list, { signal: new AbortController().signal })

beforeAll(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ck-vision-'))
  core.env = { userData: tmp, resources: join(APP, 'resources'), catalogDir: tmp, cacheDir: tmp, modelsDir: join(tmp, 'models'), logsDir: tmp, dev: false }
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const dir = join(APP, 'migrations')
  const names = readdirSync(dir).filter((f) => f.endsWith('.sql'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))))
  core.sql = new Sql(db)
  setSetting('ai.localCaptions', true)
  setSetting('ai.ocr', true)

  const [coreEnd, aiEnd] = pair()
  // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
  new RpcPeer(aiEnd, {
    'florence.run': (p: FlorenceRunIn): FlorenceRunOut => {
      calls.push({ photoId: p.photoId, task: p.task, maxTokens: p.maxTokens, w: p.img.w })
      return { text: answers[p.task] ?? '', tokens: 3, complete: true, ms: 1 }
    }
  })
  core.ai.set(new RpcPeer(coreEnd, {}))

  for (let i = 0; i < 3; i++) {
    const id = Number(
      db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, ?, 'jpg', 0, 0)`).run(`p${i}`, i === 2 ? 'video' : 'image')
        .lastInsertRowid
    )
    putAnalysis(id, { w: 64 + i, h: 48, data: new Uint8Array((64 + i) * 48 * 3) })
    ids.push(id)
  }
})

function installFakeModel(): void {
  const spec = MODELS.find((m) => m.id === FLORENCE)!
  const dir = join(core.env.modelsDir, FLORENCE)
  mkdirSync(dir, { recursive: true })
  for (const f of spec.files) {
    writeFileSync(join(dir, f.name), '')
    truncateSync(join(dir, f.name), f.bytes)
  }
}

describe('on-device captions and OCR (Core)', () => {
  it('needs the model: tasks disabled and on-demand runs refused until it is installed', () => {
    expect(florenceFiles()).toBeNull()
    expect(getTask('caption_local')!.enabled()).toBe(false)
    expect(() => runNow([ids[0]], 'caption')).toThrow(/Florence-2/)
    installFakeModel()
    expect(florenceFiles()?.decoder).toMatch(/decoder_model_merged_quantized\.onnx$/)
    expect(getTask('caption_local')!.enabled() && getTask('ocr')!.enabled()).toBe(true)
  })

  it('prompts per task and caption length', async () => {
    expect(promptFor('caption', 'detailed')).toEqual({ task: '<MORE_DETAILED_CAPTION>', kind: 'detailed', maxTokens: 256 })
    expect(promptFor('caption', 'short')).toEqual({ task: '<CAPTION>', kind: 'caption', maxTokens: 64 })
    expect(promptFor('ocr', 'short').task).toBe('<OCR>')
    // The caption length is part of the task version, so switching it re-captions.
    const v = getTask('caption_local')!.version
    await setCoreSetting('ai.captionDetail', 'short')
    expect(getTask('caption_local')!.version).not.toBe(v)
    await setCoreSetting('ai.captionDetail', 'detailed')
  })

  it('background tasks write local rows with model provenance; FTS indexes captions and recognised text', async () => {
    answers['<MORE_DETAILED_CAPTION>'] = 'A white sign on a station wall.'
    answers['<OCR>'] = 'GRAND CENTRAL\nTrack 42'
    expect(await runTask('caption_local', [ids[0], ids[1]])).toEqual(new Map())
    answers['<OCR>'] = ''
    await runTask('ocr', [ids[1]])
    answers['<OCR>'] = 'GRAND CENTRAL\nTrack 42'
    await runTask('ocr', [ids[0]])
    expect(calls.map((c) => [c.photoId, c.task, c.w])).toEqual([
      [ids[0], '<MORE_DETAILED_CAPTION>', 64],
      [ids[1], '<MORE_DETAILED_CAPTION>', 65],
      [ids[1], '<OCR>', 65],
      [ids[0], '<OCR>', 64]
    ])
    const version = modelVersion(FLORENCE)
    const base = { lang: 'en', origin: 'local', model_id: FLORENCE, model_version: version, provider_id: null, confidence: null, status: 'suggested' }
    expect(rows(ids[0])).toEqual([
      { ...base, kind: 'detailed', text: 'A white sign on a station wall.' },
      { ...base, kind: 'ocr_text', text: 'GRAND CENTRAL\nTrack 42' }
    ])
    // Nothing legible → no OCR row.
    expect(rows(ids[1]).map((r) => r.kind)).toEqual(['detailed'])

    drainFts()
    expect(fts('central')).toEqual([ids[0]])
    expect(fts('"track 42"')).toEqual([ids[0]])
    expect(fts('station')).toEqual([ids[0], ids[1]])
    expect(count({ field: 'has_text', cmp: '=', value: true })).toBe(1)
    expect(count({ field: 'text', cmp: 'has', value: 'central' })).toBe(1)

    const texts = localTexts(ids[0])
    expect(texts.map((x) => [x.kind, x.modelName, x.modelVersion])).toEqual(
      expect.arrayContaining([
        ['detailed', MODELS.find((m) => m.id === FLORENCE)!.name, version],
        ['ocr_text', MODELS.find((m) => m.id === FLORENCE)!.name, version]
      ])
    )
    expect(visionStatus()).toMatchObject({ installed: true, captioned: 2, withText: 1 })
  })

  it('re-runs replace the suggestion; dismissed or accepted text is not suggested again; empty text removes it', () => {
    const v = modelVersion(FLORENCE)
    expect(storeLocalText(db, ids[0], 'detailed', 'Two people in a station.', FLORENCE, v)).toBe(true)
    expect(
      rows(ids[0])
        .filter((r) => r.kind === 'detailed')
        .map((r) => r.text)
    ).toEqual(['Two people in a station.'])
    // A short caption replaces the paragraph (one pending local caption per photo).
    expect(storeLocalText(db, ids[0], 'caption', 'A station.', FLORENCE, v)).toBe(true)
    expect(
      rows(ids[0])
        .filter((r) => r.kind !== 'ocr_text')
        .map((r) => [r.kind, r.text])
    ).toEqual([['caption', 'A station.']])
    db.prepare(`UPDATE ai_descriptions SET status = 'rejected' WHERE photo_id = ? AND kind = 'ocr_text'`).run(ids[0])
    expect(storeLocalText(db, ids[0], 'ocr_text', 'GRAND CENTRAL\nTrack 42', FLORENCE, v)).toBe(false)
    drainFts()
    expect(fts('central')).toEqual([])
    expect(count({ field: 'has_text', cmp: '=', value: true })).toBe(0)
    expect(storeLocalText(db, ids[0], 'ocr_text', 'EXIT 7', FLORENCE, v)).toBe(true)
    expect(storeLocalText(db, ids[0], 'ocr_text', '', FLORENCE, v)).toBe(false)
    expect(
      rows(ids[0])
        .filter((r) => r.kind === 'ocr_text')
        .map((r) => r.status)
    ).toEqual(['rejected'])
    db.prepare(`UPDATE ai_descriptions SET status = 'accepted' WHERE photo_id = ? AND kind = 'caption'`).run(ids[0])
    expect(storeLocalText(db, ids[0], 'caption', 'A station.', FLORENCE, v)).toBe(false)
    expect(
      rows(ids[0])
        .filter((r) => r.kind === 'caption')
        .map((r) => r.status)
    ).toEqual(['accepted'])
  })

  it('on-demand runs process the selection (videos skipped) and settle the background task rows', async () => {
    enqueue('ocr', [ids[1]], true)
    expect(db.prepare(`SELECT status FROM processing_state WHERE task = 'ocr' AND photo_id = ?`).pluck().get(ids[1])).toBe('pending')
    answers['<OCR>'] = 'SALIDA'
    calls.length = 0
    expect(runNow([ids[1], ids[2]], 'ocr')).toBe(1)
    expect(() => runNow([ids[2]], 'ocr')).toThrow(/videos/)
    await vi.waitFor(() => expect(rows(ids[1]).some((r) => r.kind === 'ocr_text' && r.text === 'SALIDA')).toBe(true))
    expect(calls.map((c) => c.photoId)).toEqual([ids[1]])
    await vi.waitFor(() => expect(db.prepare(`SELECT status FROM processing_state WHERE task = 'ocr' AND photo_id = ?`).pluck().get(ids[1])).toBe('done'))
  })
})
