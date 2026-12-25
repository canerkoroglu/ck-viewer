import { expect, it } from 'vitest'
import { VectorIndex } from '../src/ai/clip/vector-index'
import { SIGLIP_SIZE, writePixelValues, type Rgb } from '../src/ai/clip/preprocess'
import { clusterFaces, incrementalCluster, matchFaces, type ClusterInput } from '../src/ai/faces/cluster'
import { l2normalize } from '../src/ai/faces/embed'
import type { Prototype } from '../src/ai/faces/store'
import { letterbox } from '../src/ai/faces/yunet'
import { florencePixels } from '../src/ai/florence/preprocess'
import { table, time, type Row } from './report'

/**
 * `pnpm bench`: the AI process's own math (everything around the ONNX runs) on synthetic vectors and images; needs no
 * model files. `BENCH_VECTORS` sets the image-index size (default 100k), `BENCH_FACES` the clustering pool (default
 * 10k; the app caps it at 20k, and the cost grows with its square).
 */

const VECTORS = Number(process.env.BENCH_VECTORS ?? 100_000)
const FACES = Number(process.env.BENCH_FACES ?? 10_000)
const CLIP_DIM = 768
const SFACE_DIM = 128

/** mulberry32: small, fast, deterministic. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rnd = prng(7)

function randomUnit(dim: number): Float32Array {
  const v = new Float32Array(dim)
  for (let i = 0; i < dim; i++) v[i] = rnd() - 0.5
  return l2normalize(v)
}
function near(v: Float32Array, noise: number): Float32Array {
  return l2normalize(v.map((x) => x + (rnd() - 0.5) * noise))
}

/** `n` faces of `people` people, one face per photo, SFace-sized. */
function faces(n: number, people: number, firstId = 1): ClusterInput {
  const centres = Array.from({ length: people }, () => randomUnit(SFACE_DIM))
  const out: ClusterInput = { ids: [], photos: [], vecs: [] }
  for (let i = 0; i < n; i++) {
    out.ids.push(firstId + i)
    out.photos.push(firstId + i)
    out.vecs.push(near(centres[i % people], 0.16))
  }
  return out
}

function photo(w: number, h: number): Rgb {
  const data = new Uint8Array(w * h * 3)
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 9) * 17) & 255
  return { w, h, data }
}

it('AI math benchmark', async () => {
  const rows: Row[] = []

  // Vectors in blocks of near-identical neighbours, like shots of one scene.
  const vecs: Float32Array[] = []
  for (let i = 0; i < VECTORS; i++) vecs.push(i % 8 ? near(vecs[i - (i % 8)], 0.02) : randomUnit(CLIP_DIM))
  let idx = new VectorIndex(CLIP_DIM)
  rows.push(
    await time(
      `image index build (${VECTORS} × ${CLIP_DIM})`,
      () => {
        idx = new VectorIndex(CLIP_DIM)
        vecs.forEach((v, i) => idx.upsert(i + 1, v))
        return `${idx.size} rows`
      },
      3,
      1
    )
  )
  expect(idx.size).toBe(VECTORS)
  const q = near(vecs[0], 0.02)
  rows.push(await time('semantic search, few hits', () => `${idx.search(q, 5000, 0.5).length} hits`, 15))
  rows.push(await time('semantic search, many hits (top 5000)', () => `${idx.search(q, 5000, 0).length} hits`, 15))
  const items = vecs.map((_, i) => ({ id: i + 1, t: i * 1000 }))
  rows.push(await time('near-duplicate pairs (60 s window)', () => `${idx.nearPairs(items, 60_000, 30, 0.9).length} pairs`, 3, 1))

  const pool = faces(FACES, Math.round(FACES / 40))
  rows.push(await time(`face clustering (${FACES} faces)`, async () => `${(await clusterFaces(pool, 0.42, 3)).length} clusters`, 3, 1))
  const fresh = faces(8, 4, 1_000_000)
  const labelled = { ...pool, labels: pool.ids.map(() => 0) }
  rows.push(await time(`incremental clustering (8 new vs ${FACES})`, () => `${incrementalCluster(labelled, fresh, 0.42, 3).assign.size} assigned`, 15))
  const protos: Prototype[] = []
  for (let p = 1; p <= 300; p++) for (let k = 0; k < 9; k++) protos.push({ personId: p, idx: k, vec: randomUnit(SFACE_DIM), support: 1 })
  const found = pool.vecs.slice(0, 2000)
  rows.push(await time('match 2000 faces against 300 people', () => `${matchFaces(found, protos).flat().length} candidates`, 5))

  const img = photo(1280, 853)
  const px = new Float32Array(3 * SIGLIP_SIZE * SIGLIP_SIZE)
  rows.push(
    await time(
      'SigLIP preprocessing (1280 px photo)',
      () => {
        writePixelValues(img, px)
        return `${SIGLIP_SIZE} px`
      },
      30
    )
  )
  rows.push(await time('YuNet preprocessing (1280 px photo)', () => `${letterbox(img).tensor.length} floats`, 30))
  rows.push(await time('YuNet preprocessing (one quarter of it)', () => `${letterbox(img, 0, 0, 736, 490).tensor.length} floats`, 30))
  rows.push(await time('Florence-2 preprocessing (1280 px photo)', () => `${florencePixels(img).length} floats`, 10))

  // The benchmark report is this file's output.
  // oxlint-disable-next-line no-console
  console.log(table(rows))
})
