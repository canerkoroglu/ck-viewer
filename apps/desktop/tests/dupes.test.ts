import { describe, expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { analysisImage, dHashOf, dominantOf } from '../src/media/decode'
import { HashIndex, UnionFind, hamming, popcount32 } from '../src/core/dupes/hamming'
import { detect, pickKeeper, weakHash, type DupRow, type KeeperFacts } from '../src/core/dupes/detect'
import { rankVisual } from '../src/core/search/similar'

// Assertions compare booleans / joined strings only: failing diffs must not dump numeric arrays.

const LIB = '.cache/fixtures/library'

/** 64-bit hash → [hi, lo] uint32 halves (the detector reads them from SQL). */
function splitHash(v: bigint): [number, number] {
  const u = BigInt.asUintN(64, v)
  return [Number(u >> 32n), Number(u & 0xffffffffn)]
}

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s
  }
}

describe('hamming', () => {
  test('popcount and split', () => {
    const r = rng(7)
    let ok = true
    for (let i = 0; i < 2000; i++) {
      const v = r()
      const ref = v
        .toString(2)
        .split('')
        .filter((c) => c === '1').length
      if (popcount32(v) !== ref) ok = false
    }
    expect(ok, 'popcount32 matches bit counting').toBe(true)
    expect(hamming(0xffffffff, 0xffffffff, 0, 0) === 64, 'distance all bits').toBe(true)
  })

  test('band multi-index equals brute force on random hashes', () => {
    const r = rng(42)
    const n = 1500
    const hi = new Uint32Array(n)
    const lo = new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % 3 === 0) {
        // plant a near neighbour of a previous hash: flip up to 9 random bits
        const src = r() % i
        hi[i] = hi[src]
        lo[i] = lo[src]
        const flips = r() % 10
        for (let f = 0; f < flips; f++) {
          const bit = r() % 64
          if (bit < 32) hi[i] = (hi[i] ^ (1 << bit)) >>> 0
          else lo[i] = (lo[i] ^ (1 << (bit - 32))) >>> 0
        }
      } else {
        hi[i] = r()
        lo[i] = r()
      }
    }
    const idx = new HashIndex(hi, lo)
    for (const radius of [0, 1, 3, 4, 6, 8]) {
      const brute = new Set<string>()
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (hamming(hi[i], lo[i], hi[j], lo[j]) <= radius) brute.add(`${i}:${j}`)
      const flat = idx.pairsWithin(radius)
      const got = new Set<string>()
      let dupes = 0
      for (let k = 0; k < flat.length; k += 3) {
        const key = `${flat[k]}:${flat[k + 1]}`
        if (got.has(key)) dupes++
        got.add(key)
      }
      const same = brute.size === got.size && [...brute].every((p) => got.has(p))
      expect(same && dupes === 0, `radius ${radius}: brute ${brute.size} pairs, index ${got.size} pairs, repeats ${dupes}`).toBe(true)
      expect(brute.size > 0 || radius === 0, `radius ${radius} exercised`).toBe(true)
    }
  })

  test('detection over 100k photos runs in seconds', () => {
    const r = rng(9)
    const rows: DupRow[] = []
    for (let id = 1; id <= 100_000; id++) {
      const copy = id % 50 === 0 ? rows[id - 2] : null
      rows.push({
        id,
        size: copy ? copy.size : 1_000_000 + (r() % 4_000_000),
        w: 4000,
        h: 3000,
        hash: copy ? copy.hash : null,
        hi: copy ? copy.hi : r(),
        lo: copy ? (copy.lo! ^ 1) >>> 0 : r(),
        rgb: copy ? copy.rgb : r() & 0xffffff
      })
    }
    const t0 = Date.now()
    const groups = detect(rows, { contentDistance: 6 })
    const ms = Date.now() - t0
    const content = groups.filter((g) => g.kind === 'content').length
    expect(ms < 5000, `took ${ms} ms`).toBe(true)
    expect(content >= 1900, `content groups found: ${content}`).toBe(true)
  }, 30_000)

  test('union-find components', () => {
    const uf = new UnionFind(6)
    uf.union(0, 2)
    uf.union(2, 4)
    uf.union(1, 5)
    expect(
      JSON.stringify(uf.groups()) ===
        JSON.stringify([
          [0, 2, 4],
          [1, 5]
        ]),
      'components'
    ).toBe(true)
  })
})

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

describe('fixture duplicates', () => {
  test('exact, resized and re-encoded copies group with their originals; gradients do not', async () => {
    const files = walk(LIB).sort()
    const rows: DupRow[] = []
    const nameOf = new Map<number, string>()
    let id = 1
    for (const f of files) {
      const a = await analysisImage({ path: f, ext: f.split('.').pop()!, mt: 'image' }, 1280)
      const [hi, lo] = splitHash(BigInt(await dHashOf(a)))
      const buf = readFileSync(f)
      nameOf.set(id, relative(LIB, f))
      rows.push({ id, size: buf.length, w: a.w, h: a.h, hash: createHash('sha256').update(buf).digest('hex'), hi, lo, rgb: await dominantOf(a) })
      id++
    }
    const groups = detect(rows, { contentDistance: 6 })
    const names = (kind: string) =>
      groups
        .filter((g) => g.kind === kind)
        .map((g) =>
          g.ids
            .map((i) => nameOf.get(i)!.split('/').pop())
            .sort()
            .join('+')
        )
        .sort()
    const exact = names('exact')
    const content = names('content')
    expect(exact.join(' | '), 'exact groups').toBe('copy-of-first.jpg+sts061-05-031.jpg')
    expect(content.join(' | '), 'content groups').toBe('copy-of-first.jpg+first-resized.jpg+sts061-05-031.jpg | second-reencoded.jpg+sts061-11-004.jpg')
    expect(names('size').join(' | '), 'size groups (exact copy is covered by the exact group)').toBe('')
    const all = groups.flatMap((g) => g.ids.map((i) => nameOf.get(i)!))
    expect(
      all.some((n) => n.startsWith('misc/')),
      'no gradient / flat image in any group'
    ).toBe(false)
  }, 120_000)

  test('weak hashes are excluded', () => {
    expect(weakHash(0, 0) && weakHash(0xffffffff, 0xfffffffe) && !weakHash(0x0f0f0f0f, 0x33333333), 'weak hash detection').toBe(true)
  })

  test('size candidates need different or unknown content', () => {
    const base = { w: 4000, h: 3000, hi: null, lo: null, rgb: null }
    const rows: DupRow[] = [
      { id: 1, size: 5000, hash: null, ...base },
      { id: 2, size: 5000, hash: null, ...base },
      { id: 3, size: 6000, hash: 'aa', ...base },
      { id: 4, size: 6000, hash: 'aa', ...base }
    ]
    const g = detect(rows, { contentDistance: 6 })
    const kinds = g
      .map((x) => `${x.kind}:${x.ids.join('+')}`)
      .sort()
      .join(' ')
    expect(kinds, 'size group for unknown hashes, exact for identical').toBe('exact:3+4 size:1+2')
  })

  test('near groups skip sets already covered by an exact group', () => {
    const base = { w: 10, h: 10, hi: null, lo: null, rgb: null }
    const rows: DupRow[] = [1, 2, 3, 4].map((id) => ({ id, size: id < 3 ? 100 : 100 + id, hash: id < 3 ? 'ab' : null, ...base }))
    const g = detect(rows, {
      contentDistance: 6,
      nearPairs: [
        [1, 2, 0.99],
        [3, 4, 0.96]
      ]
    })
    expect(
      g
        .map((x) => `${x.kind}:${x.ids.join('+')}`)
        .sort()
        .join(' '),
      'near only for the new pair'
    ).toBe('exact:1+2 near:3+4')
  })
})

describe('keeper', () => {
  test('copies of one shot: resolution, then size, then metadata, then age', () => {
    const f = (id: number, w: number, size: number, meta: number, age: number | null): KeeperFacts => ({
      id,
      w,
      h: w,
      size,
      meta,
      age,
      blur: null,
      faceFocus: null,
      exposure: null
    })
    expect(pickKeeper([f(1, 100, 10, 0, 1), f(2, 200, 5, 0, 2)], 'exact') === 2, 'higher resolution wins').toBe(true)
    expect(pickKeeper([f(1, 100, 10, 0, 1), f(2, 100, 20, 0, 2)], 'exact') === 2, 'larger file wins').toBe(true)
    expect(pickKeeper([f(1, 100, 10, 0, 1), f(2, 100, 10, 3, 2)], 'exact') === 2, 'more metadata wins').toBe(true)
    expect(pickKeeper([f(1, 100, 10, 0, 9), f(2, 100, 10, 0, 2)], 'exact') === 2, 'older wins').toBe(true)
    expect(pickKeeper([f(3, 100, 10, 0, null), f(2, 100, 10, 0, null)], 'exact') === 2, 'lowest id breaks ties').toBe(true)
  })
})

describe('visual similarity', () => {
  test('ranks identical first and respects the floor', () => {
    const refs = [{ id: 1, hi: 0x12345678, lo: 0x9abcdef0, rgb: 0x808080 }]
    const rows = [refs[0], { id: 2, hi: 0x12345679, lo: 0x9abcdef0, rgb: 0x818181 }, { id: 3, hi: 0xedcba987, lo: 0x6543210f, rgb: 0x000000 }]
    const r = rankVisual(refs, rows, 0.8, 10)
    expect(r.ids.join(',') === '1,2' && r.scores[0] === 1, 'ordering and floor').toBe(true)
  })
})
