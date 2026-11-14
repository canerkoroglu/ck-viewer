import { describe, expect, test } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { analysisImage } from '../src/media/decode'
import { embedImages, embedTexts } from '../src/ai/clip/siglip'
import { SiglipTokenizer, SIGLIP_MAX_LEN, normalizeQuery } from '../src/ai/clip/tokenizer'
import { VectorIndex, centroid } from '../src/ai/clip/vector-index'
import { l2normalize, resizeRgb } from '../src/ai/clip/preprocess'

// Real SigLIP 2 models (download once into .cache/models/siglip2-base-224 with the URLs in src/core/models.ts).
// Assertions compare booleans / strings only so failures never dump numeric arrays.

const M = '.cache/models/siglip2-base-224/'
const LIB = '.cache/fixtures/library'
const hasModels = ['vision_model_quantized.onnx', 'text_model_quantized.onnx', 'tokenizer.json'].every((f) => existsSync(M + f))
const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, v, i) => s + v * b[i], 0)

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

describe.skipIf(!hasModels)('SigLIP tokenizer', () => {
  const tok = hasModels ? SiglipTokenizer.fromFile(M + 'tokenizer.json') : null
  const vocab = hasModels ? (JSON.parse(readFileSync(M + 'tokenizer.json', 'utf8')) as { model: { vocab: Record<string, number> } }).model.vocab : {}

  test('ids match the tokenizer.json vocabulary, <eos> appended, padded to 64', () => {
    // Gemma BPE: spaces become ▁ (no prefix space); these whole words are single vocabulary entries.
    const pieces = ['a', '▁photo', '▁of', '▁a', '▁cat']
    expect(
      pieces.every((p) => p in vocab),
      'pieces are vocabulary entries'
    ).toBe(true)
    const expected = [...pieces.map((p) => vocab[p]), vocab['<eos>']]
    const ids = tok!.ids('a photo of a cat')
    expect(ids.join(',') === expected.join(','), 'token ids from tokenizer.json').toBe(true)
    const row = tok!.encode('A  Photo of a CAT ')
    expect(row.length === SIGLIP_MAX_LEN, 'row length').toBe(true)
    const head = Array.from(row.slice(0, expected.length), Number)
    expect(head.join(',') === expected.join(','), 'lowercased + whitespace-normalised query encodes the same').toBe(true)
    expect(
      Array.from(row.slice(expected.length)).every((v) => v === BigInt(vocab['<pad>'])),
      'right-padded with <pad>'
    ).toBe(true)
    expect(normalizeQuery(' Ünïcode  TEXT ') === 'ünïcode text', 'normalisation').toBe(true)
  })

  test('long queries are truncated with <eos> kept last', () => {
    const row = tok!.encode(Array.from({ length: 200 }, (_, i) => `word${i}`).join(' '))
    expect(row.length === SIGLIP_MAX_LEN && row[SIGLIP_MAX_LEN - 1] === BigInt(vocab['<eos>']), 'eos last').toBe(true)
  })
})

describe('vector index', () => {
  test('int8 index ranks like exact float search', () => {
    let s = 12345
    const rand = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32) * 2 - 1
    const dim = 64
    const vecs = Array.from({ length: 500 }, () => l2normalize(Float32Array.from({ length: dim }, rand)))
    const idx = new VectorIndex(dim)
    vecs.forEach((v, i) => idx.upsert(i + 1, v))
    const q = vecs[17]
    const exact = vecs.map((v, i) => ({ id: i + 1, s: dot(q, v) })).sort((a, b) => b.s - a.s)
    const hits = idx.search(q, 10, -1)
    expect(hits[0].id === 18 && Math.abs(hits[0].score - 1) < 0.01, 'self is the best hit').toBe(true)
    const maxErr = Math.max(...hits.map((h) => Math.abs(h.score - dot(q, vecs[h.id - 1]))))
    expect(maxErr < 0.01, 'quantisation error small').toBe(true)
    const overlap = hits.filter((h) => exact.slice(0, 10).some((e) => e.id === h.id)).length
    expect(overlap >= 9, 'top-10 overlap with exact search').toBe(true)
    idx.remove(18)
    expect(!idx.has(18) && idx.size === 499 && idx.search(q, 1, -1)[0].id !== 18, 'remove').toBe(true)
    const c = centroid([vecs[0], vecs[1]])!
    expect(Math.abs(dot(c, c) - 1) < 1e-5, 'centroid is normalised').toBe(true)
  })

  test('near pairs only within the time window', () => {
    const idx = new VectorIndex(2)
    idx.upsert(1, l2normalize(Float32Array.from([1, 0])))
    idx.upsert(2, l2normalize(Float32Array.from([1, 0.05])))
    idx.upsert(3, l2normalize(Float32Array.from([1, 0.05])))
    const pairs = idx.nearPairs(
      [
        { id: 1, t: 0 },
        { id: 2, t: 1000 },
        { id: 3, t: 10_000_000 }
      ],
      60_000,
      10,
      0.95
    )
    expect(pairs.map((p) => `${p[0]}-${p[1]}`).join(' ') === '1-2', 'windowed pairs').toBe(true)
  })

  test('antialiased resize keeps flat colour', () => {
    const src = { w: 300, h: 200, data: new Uint8Array(300 * 200 * 3).fill(77) }
    const r = resizeRgb(src, 224, 224)
    expect(r.w === 224 && r.data.every((v) => v === 77), 'flat colour preserved').toBe(true)
  })
})

describe.skipIf(!hasModels)('SigLIP 2 embeddings on fixtures', () => {
  test('"a group of astronauts" ranks crew photos above gradients; relevance floor separates them', async () => {
    const files = walk(LIB).sort()
    const names = files.map((f) => relative(LIB, f))
    const imgs = []
    for (const f of files) imgs.push(await analysisImage({ path: f, ext: f.split('.').pop()!, mt: 'image' }, 1280))
    const vecs = await embedImages(M + 'vision_model_quantized.onnx', imgs)
    const [q, qGrad] = await embedTexts({ text: M + 'text_model_quantized.onnx', tokenizer: M + 'tokenizer.json' }, [
      'a group of astronauts',
      'a colorful gradient'
    ])
    const isSynthetic = (n: string) => n.startsWith('misc/')
    const crew = vecs.filter((_, i) => !isSynthetic(names[i])).map((v) => dot(q, v))
    const grad = vecs.filter((_, i) => isSynthetic(names[i])).map((v) => dot(q, v))
    expect(Math.min(...crew) > Math.max(...grad), 'every crew photo above every gradient').toBe(true)

    const idx = new VectorIndex(vecs[0].length)
    vecs.forEach((v, i) => idx.upsert(i + 1, v))
    const floor = 0.07 // default `semantic.minScore`
    const hits = idx.search(q, 100, floor).map((h) => names[h.id - 1])
    expect(hits.some(isSynthetic), 'no gradient above the default floor').toBe(false)
    expect(hits.length >= crew.length - 2, 'nearly all crew photos above the default floor').toBe(true)
    const gradHits = idx.search(qGrad, 100, floor).map((h) => names[h.id - 1])
    expect(gradHits.length > 0 && gradHits.every(isSynthetic), 'gradient query finds only gradients').toBe(true)

    const at = (n: string) => vecs[names.indexOf(n)]
    expect(dot(at('duplicates/copy-of-first.jpg'), at('trip-italy/sts061-05-031.jpg')) > 0.999, 'exact copy embeds identically').toBe(true)
    expect(dot(at('duplicates/first-resized.jpg'), at('trip-italy/sts061-05-031.jpg')) > 0.95, 'resized copy is a near duplicate').toBe(true)
  }, 300_000)
})
