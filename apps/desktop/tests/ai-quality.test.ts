import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { VOCAB } from '@shared/ai-vocab'
import { EXPOSURE_FLAG, exposureOf } from '@shared/exposure'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { pickKeeper, type KeeperFacts } from '../src/core/dupes/detect'
import { installFromPath, isInstalled } from '../src/core/models'
import { compileRule } from '../src/core/rules-sql'
import { storeLabels } from '../src/core/search/labels'
import { scoreLabels } from '../src/ai/clip/zeroshot'
import type { RuleNode } from '@shared/query'

/** AI quality features: zero-shot labels → ai_labels / suggestions / rule, exposure score, offline model install, keeper. */

const APP = join(__dirname, '..')
let db: Database.Database

beforeAll(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(
    ['0001_init.sql', '0005_organize.sql', '0014_ai_quality.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')])
  )
  migrate(db, loadMigrations(files))
  core.sql = new Sql(db)
  db.exec(`INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at) VALUES (1, 'a', 'image', 'jpg', 0, 0), (2, 'b', 'image', 'jpg', 0, 0)`)
})

const count = (rule: RuleNode) => {
  const c = compileRule(rule)
  return db
    .prepare<unknown[], number>(`SELECT count(*) AS n FROM photos p WHERE ${c.sql}`)
    .pluck()
    .get(...c.params)
}

const unit = (dim: number, i: number) => Float32Array.from({ length: dim }, (_, k) => (k === i ? 1 : 0))

describe('zero-shot tag suggestions', () => {
  // Fake embeddings: one axis per label; the image leans towards "dog" and "beach", the rest of its mass is off-vocabulary.
  const names = ['dog', 'beach', 'car', 'sunset', 'cat', 'pizza']
  const labels = names.map((_, i) => unit(8, i))
  const img = (dog: number, beach: number) => {
    const v = new Float32Array(8)
    v[0] = dog
    v[1] = beach
    v[7] = Math.sqrt(1 - dog * dog - beach * beach)
    return v
  }
  const suggestions = (photoId: number) =>
    db
      .prepare<[number], { path: string; status: string; source: string; model: string; version: string }>(
        `SELECT t.path, pt.status, pt.source, pt.model_id AS model, pt.model_version AS version FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.photo_id = ? ORDER BY t.path`
      )
      .all(photoId)

  it('vocabulary labels are unique and every category is a default one', () => {
    expect(new Set(VOCAB.map((v) => v.label)).size).toBe(VOCAB.length)
    const cats = new Set(VOCAB.map((v) => v.category).filter(Boolean))
    expect([...cats].every((c) => ['Family', 'Vacation', 'Landscape', 'Architecture', 'Animals', 'Food', 'Events', 'Documents'].includes(c!))).toBe(true)
  })

  it('scores labels against the image baseline, writes ai_labels + ai_local suggestions, and the ai_label rule matches', () => {
    const scored = scoreLabels(img(0.1, 0.095), labels, names)
    expect(scored.map((s) => s.label)).toEqual(['dog', 'beach'])
    expect(scored.every((s) => s.score >= 0.5 && s.score <= 1)).toBe(true)
    expect(scoreLabels(img(0.02, 0.01), labels, names)).toEqual([])

    const n = storeLabels(db, [{ photoId: 1, labels: scored }], 'siglip2-base-224', 'v-test')
    expect(n).toBe(2)
    const stored = db
      .prepare<[], { label: string; model_id: string; model_version: string }>(
        'SELECT label, model_id, model_version FROM ai_labels WHERE photo_id = 1 ORDER BY label'
      )
      .all()
    expect(stored.map((r) => `${r.label}:${r.model_id}:${r.model_version}`)).toEqual(['beach:siglip2-base-224:v-test', 'dog:siglip2-base-224:v-test'])
    // Filed under the default categories, as on-device suggestions with provenance.
    expect(suggestions(1)).toEqual([
      { path: 'Animals|Dog', status: 'suggested', source: 'ai_local', model: 'siglip2-base-224', version: 'v-test' },
      { path: 'Landscape|Beach', status: 'suggested', source: 'ai_local', model: 'siglip2-base-224', version: 'v-test' }
    ])
    expect(count({ field: 'ai_label', cmp: '=', value: 'dog' })).toBe(1)
    expect(count({ field: 'ai_label', cmp: '=', value: 'Dog' })).toBe(1)
    expect(count({ field: 'ai_label', cmp: '=', value: ['dog', 0.99] })).toBe(0)
    expect(count({ field: 'ai_label', cmp: '=', value: ['beach', 0.5] })).toBe(1)
    expect(count({ field: 'ai_label', cmp: '=', value: 'car' })).toBe(0)
  })

  it('remembers rejections and drops stale pending suggestions on re-labelling', () => {
    db.exec(`UPDATE photo_tags SET status = 'rejected' WHERE photo_id = 1 AND tag_id = (SELECT id FROM tags WHERE path = 'Animals|Dog')`)
    // Re-run (e.g. new vocabulary version): dog still matches, beach no longer does.
    storeLabels(db, [{ photoId: 1, labels: scoreLabels(img(0.1, 0.02), labels, names) }], 'siglip2-base-224', 'v-test2')
    expect(suggestions(1).map((s) => `${s.path}:${s.status}`)).toEqual(['Animals|Dog:rejected'])
    expect(count({ field: 'ai_label', cmp: '=', value: 'beach' })).toBe(0)
    // A user's own tag of the same name is reused instead of creating a vocabulary tag.
    db.exec(`INSERT INTO tags(id, uuid, parent_id, name, name_fold, path, created_at) VALUES (900, 'u', NULL, 'Car', 'car', 'Car', 0)`)
    db.exec(`INSERT INTO tag_closure(ancestor_id, descendant_id, depth) VALUES (900, 900, 0)`)
    storeLabels(db, [{ photoId: 2, labels: [{ label: 'car', score: 0.7 }] }], 'siglip2-base-224', 'v-test2')
    expect(suggestions(2).map((s) => s.path)).toEqual(['Car'])
  })
})

describe('exposure score', () => {
  const W = 64
  const H = 48
  const image = (px: (x: number, y: number) => number) => {
    const d = new Uint8Array(W * H * 3)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = px(x, y)
        d.set([v, v, v], (y * W + x) * 3)
      }
    return exposureOf(d, W, H, 3)
  }
  const cls = (e: { under: number; over: number }) => (e.under >= EXPOSURE_FLAG ? 'under' : e.over >= EXPOSURE_FLAG ? 'over' : 'ok')

  it('flags crushed and blown frames, not well-exposed or high-contrast ones', () => {
    expect(cls(image(() => 6))).toBe('under')
    expect(cls(image((x) => (x < W * 0.8 ? 4 : 60)))).toBe('under')
    expect(cls(image(() => 252))).toBe('over')
    expect(cls(image((x) => (x < W * 0.6 ? 250 : 200)))).toBe('over')
    expect(cls(image((x) => Math.round((x / (W - 1)) * 255)))).toBe('ok')
    expect(cls(image(() => 128))).toBe('ok')
    // Lit subject on a black backdrop, and a bright snow scene with some blown highlights.
    expect(cls(image((x) => (x < W / 2 ? 0 : 200)))).toBe('ok')
    expect(cls(image((x) => (x < W * 0.1 ? 250 : 190)))).toBe('ok')
    const e = image(() => 0)
    expect(e.under).toBe(1)
    expect(e.over).toBe(0)
  })
})

describe('offline model install', () => {
  it('rejects a file whose SHA-256 does not match the catalog entry and keeps nothing of it', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ck-models-'))
    core.env = { userData: tmp, resources: join(APP, 'resources'), catalogDir: tmp, cacheDir: tmp, modelsDir: join(tmp, 'models'), logsDir: tmp, dev: false }
    const src = join(tmp, 'download')
    mkdirSync(src)
    writeFileSync(join(src, 'glintr100.onnx'), 'not the AuraFace weights')
    await expect(installFromPath('auraface-v1', join(src, 'glintr100.onnx'))).rejects.toThrow(/SHA-256 does not match/)
    expect(isInstalled('auraface-v1')).toBe(false)
    const dir = join(tmp, 'models', 'auraface-v1')
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
    // A folder without any of the model's files is refused up front.
    await expect(installFromPath('siglip2-base-224', src)).rejects.toThrow(/None of/)
    await expect(installFromPath('yunet-2023mar', join(src, 'glintr100.onnx'))).rejects.toThrow(/bundled/)
  })
})

describe('near-duplicate keeper', () => {
  const f = (id: number, o: Partial<KeeperFacts>): KeeperFacts => ({
    id,
    w: 4000,
    h: 3000,
    size: 5_000_000,
    meta: 0,
    age: null,
    blur: 100,
    faceFocus: null,
    exposure: 0,
    ...o
  })

  it('prefers the sharper, better-exposed, in-focus shot before resolution and size', () => {
    const soft = f(1, { blur: 20, w: 6000, h: 4000, size: 9_000_000 })
    const sharp = f(2, { blur: 300 })
    expect(pickKeeper([soft, sharp], 'near')).toBe(2)
    // Copies of one shot keep the resolution/size order.
    expect(pickKeeper([soft, sharp], 'exact')).toBe(1)
    // Exposure penalty and face focus count; tiny differences are a tie decided by resolution.
    expect(pickKeeper([f(3, { blur: 300, exposure: 0.9 }), f(4, { blur: 250 })], 'near')).toBe(4)
    expect(pickKeeper([f(5, { blur: 200, faceFocus: 20 }), f(6, { blur: 200, faceFocus: 400 })], 'near')).toBe(6)
    expect(pickKeeper([f(7, { blur: 301 }), f(8, { blur: 300, w: 5000 })], 'near')).toBe(8)
    // Without a sharpness score for every shot, the old order applies.
    expect(pickKeeper([f(9, { blur: null, w: 5000 }), f(10, { blur: 500 })], 'near')).toBe(9)
  })
})
