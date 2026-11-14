import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { open, seal } from '../src/ai/crypto'
import { FaceStore } from '../src/ai/faces/store'
import { clusterFaces, computePrototypes, incrementalCluster, matchFace } from '../src/ai/faces/cluster'
import { openVectors } from '../src/ai/vectors'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { boxStoredToDisplay, iou, matchBoxes } from '../src/core/faces/geom'
import { decide, mapClusters } from '../src/core/faces/recognize'
import { planMerge } from '../src/core/faces/pipeline'
import { seedNamedFaces } from '../src/core/faces/seed'

const APP = join(__dirname, '..')

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function unit(v: Float32Array): Float32Array {
  let s = 0
  for (const x of v) s += x * x
  const k = 1 / Math.sqrt(s)
  return v.map((x) => x * k)
}

/** `people` identities × `per` noisy samples (cos to own centre ≈ 0.8, across identities ≈ 0). */
function synthetic(people: number, per: number, dim = 64, seed = 7): { ids: number[]; photos: number[]; vecs: Float32Array[]; truth: number[] } {
  const r = rng(seed)
  const gauss = () => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())
  const centres = Array.from({ length: people }, () => unit(Float32Array.from({ length: dim }, gauss)))
  const ids: number[] = []
  const photos: number[] = []
  const vecs: Float32Array[] = []
  const truth: number[] = []
  let id = 100
  for (let p = 0; p < people; p++)
    for (let i = 0; i < per; i++) {
      const noise = unit(Float32Array.from({ length: dim }, gauss))
      vecs.push(unit(centres[p].map((c, k) => c * 1.0 + noise[k] * 0.6)))
      ids.push(id++)
      photos.push(1000 + i * people + p)
      truth.push(p)
    }
  return { ids, photos, vecs, truth }
}

describe('AES-256-GCM face vector encryption', () => {
  const key = new Uint8Array(32).map((_, i) => i * 7 + 1)
  const plain = Buffer.from(new Float32Array([0.1, -0.2, 0.3, 0.4]).buffer)

  it('round-trips with iv ‖ tag ‖ ciphertext layout and fresh IVs', () => {
    const a = seal(key, plain, 'f:m:1')
    const b = seal(key, plain, 'f:m:1')
    expect(a.length).toBe(12 + 16 + plain.length)
    expect(a.equals(b)).toBe(false)
    expect(open(key, a, 'f:m:1').equals(plain)).toBe(true)
  })

  it('detects tampering, wrong key, and rows swapped between faces', () => {
    const blob = seal(key, plain, 'f:m:1')
    for (const at of [0, 12, 28, blob.length - 1]) {
      const t = Buffer.from(blob)
      t[at] ^= 1
      expect(() => open(key, t, 'f:m:1')).toThrow()
    }
    const other = new Uint8Array(32).fill(9)
    expect(() => open(other, blob, 'f:m:1')).toThrow()
    expect(() => open(key, blob, 'f:m:2')).toThrow()
    expect(() => open(key, blob.subarray(0, 20), 'f:m:1')).toThrow()
  })

  it('stores encrypted rows, decrypts in memory, and converts back to plaintext', async () => {
    const db = openVectors(mkdtempSync(join(tmpdir(), 'ck-vec-')))
    const store = new FaceStore(db, async () => key)
    const v = unit(Float32Array.from({ length: 128 }, (_, i) => Math.sin(i)))
    await store.putFaces('sface-2021dec', [{ faceId: 5, vec: v }], true)
    const row = db.prepare('SELECT enc, vec FROM face_embeddings WHERE face_id = 5').get() as { enc: number; vec: Buffer }
    expect(row.enc).toBe(1)
    expect(row.vec.length).toBe(28 + 512)
    expect(row.vec.subarray(28).equals(Buffer.from(v.buffer))).toBe(false)
    const fresh = new FaceStore(db, async () => key)
    expect([...(await fresh.getFaces('sface-2021dec', [5])).get(5)!]).toEqual([...v])
    // Without the key the row is unreadable (treated as missing, never as garbage).
    expect((await new FaceStore(db, async () => null).getFaces('sface-2021dec', [5])).size).toBe(0)
    expect(await fresh.convertAll(false, async () => {})).toBe(1)
    const plainRow = db.prepare('SELECT enc, vec FROM face_embeddings WHERE face_id = 5').get() as { enc: number; vec: Buffer }
    expect(plainRow.enc).toBe(0)
    expect(plainRow.vec.equals(Buffer.from(v.buffer))).toBe(true)
    await fresh.setPrototypes('sface-2021dec', 9, [{ vec: v, support: 1 }], true)
    expect((db.prepare('SELECT enc FROM person_prototypes').get() as { enc: number }).enc).toBe(1)
    expect((await new FaceStore(db, async () => key).prototypes('sface-2021dec'))[0].personId).toBe(9)
  })
})

describe('clustering', () => {
  it('recovers identities and is deterministic regardless of input order', async () => {
    const s = synthetic(4, 6)
    const a = await clusterFaces(s, 0.42, 3)
    const order = s.ids.map((_, i) => i).sort((x, y) => ((x * 7919) % 23) - ((y * 7919) % 23))
    const b = await clusterFaces({ ids: order.map((i) => s.ids[i]), photos: order.map((i) => s.photos[i]), vecs: order.map((i) => s.vecs[i]) }, 0.42, 3)
    expect(b).toEqual(a)
    expect(a.length).toBe(4)
    const truthOf = new Map(s.ids.map((id, i) => [id, s.truth[i]]))
    for (const c of a) expect(new Set(c.map((id) => truthOf.get(id))).size).toBe(1)
  })

  it('never puts two faces of one photo in a cluster and dissolves small groups', async () => {
    const s = synthetic(1, 5)
    s.photos[1] = s.photos[0]
    const [c] = await clusterFaces(s, 0.42, 3)
    expect(c.includes(s.ids[0]) && c.includes(s.ids[1])).toBe(false)
    expect(await clusterFaces(synthetic(1, 2), 0.42, 3)).toEqual([])
  })

  it('incremental: joins the majority cluster or seeds a new one', () => {
    const s = synthetic(2, 5)
    const pool = {
      ids: s.ids.slice(0, 8),
      photos: s.photos.slice(0, 8),
      labels: s.ids.slice(0, 8).map((_, i) => (s.truth[i] === 0 ? 11 : 0)),
      vecs: s.vecs.slice(0, 8)
    }
    const fresh = { ids: s.ids.slice(8), photos: s.photos.slice(8), vecs: s.vecs.slice(8) }
    const { assign } = incrementalCluster(pool, fresh, 0.42, 3)
    // Fresh faces 8, 9 belong to identity 1 (unclustered in the pool) → provisional cluster with their neighbours.
    for (const id of fresh.ids) expect(assign.get(id)).toBeLessThan(0)
    const { assign: joined } = incrementalCluster(pool, { ids: [999], photos: [1], vecs: [s.vecs[0]] }, 0.42, 3)
    expect(joined.get(999)).toBe(11)
  })

  it('keeps cluster ids stable by overlap', () => {
    const old = new Map<number, number | null>([
      [1, 50],
      [2, 50],
      [3, 50],
      [4, 60],
      [5, 60],
      [6, null]
    ])
    expect(
      mapClusters(old, [
        [1, 2, 3, 6],
        [4, 5],
        [7, 8, 9]
      ])
    ).toEqual([50, 60, null])
    // A cluster that lost most of its members to a different group is not reused twice.
    expect(
      mapClusters(old, [
        [1, 4, 5],
        [2, 3]
      ])
    ).toEqual([60, 50])
  })

  it('prototypes: centroid + medoids, score blends medoid and centroid', () => {
    const s = synthetic(2, 12)
    const protos0 = computePrototypes(s.vecs.filter((_, i) => s.truth[i] === 0))
    expect(protos0[0].support).toBe(12)
    expect(protos0.length).toBeLessThanOrEqual(9)
    const protos1 = computePrototypes(s.vecs.filter((_, i) => s.truth[i] === 1))
    const all = [
      ...protos0.map((p, idx) => ({ personId: 1, idx, vec: p.vec, support: p.support })),
      ...protos1.map((p, idx) => ({ personId: 2, idx, vec: p.vec, support: p.support }))
    ]
    const probe = synthetic(2, 13, 64, 7)
    const c = matchFace(probe.vecs[12], all)
    expect(c[0].personId).toBe(1)
    expect(c[0].score).toBeGreaterThan(c[1].score + 0.2)
  })
})

describe('recognition decisions', () => {
  const t = { auto: 0.45, suggest: 0.363 }
  const none = () => false
  const many = () => 10

  it('applies margin, confirmed-count and threshold rules', () => {
    const d = decide(
      [
        {
          id: 1,
          photoId: 1,
          cands: [
            { personId: 7, score: 0.6 },
            { personId: 8, score: 0.3 }
          ]
        },
        {
          id: 2,
          photoId: 2,
          cands: [
            { personId: 7, score: 0.6 },
            { personId: 8, score: 0.56 }
          ]
        },
        { id: 3, photoId: 3, cands: [{ personId: 7, score: 0.4 }] },
        { id: 4, photoId: 4, cands: [{ personId: 7, score: 0.2 }] }
      ],
      t,
      none,
      many,
      () => new Set()
    )
    expect(d.get(1)).toMatchObject({ assignment: 'auto', personId: 7 })
    expect(d.get(2)).toMatchObject({ assignment: 'suggested', suggestedId: 7 })
    expect(d.get(3)).toMatchObject({ assignment: 'suggested', suggestedId: 7 })
    expect(d.get(4)).toMatchObject({ assignment: 'none', personId: null })
    const few = decide(
      [{ id: 1, photoId: 1, cands: [{ personId: 7, score: 0.9 }] }],
      t,
      none,
      () => 2,
      () => new Set()
    )
    expect(few.get(1)?.assignment).toBe('suggested')
  })

  it('respects rejections and the same-photo constraint', () => {
    const d = decide(
      [
        {
          id: 1,
          photoId: 1,
          cands: [
            { personId: 7, score: 0.7 },
            { personId: 8, score: 0.5 }
          ]
        },
        {
          id: 2,
          photoId: 1,
          cands: [
            { personId: 7, score: 0.8 },
            { personId: 9, score: 0.4 }
          ]
        },
        {
          id: 3,
          photoId: 2,
          cands: [
            { personId: 7, score: 0.9 },
            { personId: 8, score: 0.6 }
          ]
        },
        { id: 4, photoId: 3, cands: [{ personId: 7, score: 0.9 }] }
      ],
      t,
      (f, p) => f === 3 && p === 7,
      many,
      (photo) => new Set(photo === 3 ? [7] : [])
    )
    expect(d.get(2)).toMatchObject({ assignment: 'auto', personId: 7 })
    expect(d.get(1)).toMatchObject({ suggestedId: 8 })
    // Rejected for 7 → its next candidate 8 wins clearly (no competing runner-up) and becomes automatic.
    expect(d.get(3)).toMatchObject({ assignment: 'auto', personId: 8 })
    expect(d.get(4)?.assignment).toBe('none')
  })
})

describe('imported regions', () => {
  it('maps stored-orientation boxes to display space', () => {
    const b = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }
    for (const [k, v] of Object.entries(boxStoredToDisplay(1, b))) expect(v).toBeCloseTo(b[k as keyof typeof b])
    const r6 = boxStoredToDisplay(6, b)
    expect(r6.x).toBeCloseTo(0.7)
    expect(r6.y).toBeCloseTo(0.1)
    expect(r6.w).toBeCloseTo(0.1)
    expect(r6.h).toBeCloseTo(0.3)
    // Rotating 90° CW then 90° CCW is the identity.
    expect(iou(boxStoredToDisplay(8, boxStoredToDisplay(6, b)), b)).toBeCloseTo(1)
    expect(matchBoxes([b], [{ ...b, x: 0.12 }, b], 0.5).map(([i, j]) => [i, j])).toEqual([[0, 1]])
  })

  const row = (
    id: number,
    source: 'detector' | 'manual' | 'xmp_mwg',
    box: { x: number; y: number; w: number; h: number },
    extra: Partial<{ assignment: string; alt_box: string | null }> = {}
  ) => ({
    id,
    source,
    ...box,
    assignment: extra.assignment ?? 'none',
    person_id: null,
    landmarks: null,
    det_score: null,
    alt_box: extra.alt_box ?? null
  })
  const det = (box: { x: number; y: number; w: number; h: number }) => ({ ...box, score: 0.9, kps: new Array(10).fill(0.5) })

  it('merges detections: carry-over, manual landmarks, and the better orientation interpretation', () => {
    const display = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }
    const alt = { x: 0.6, y: 0.5, w: 0.2, h: 0.2 }
    const plan = planMerge(
      [
        row(1, 'detector', { x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, { assignment: 'confirmed' }),
        row(2, 'detector', { x: 0.0, y: 0.8, w: 0.1, h: 0.1 }),
        row(3, 'manual', { x: 0.82, y: 0.05, w: 0.1, h: 0.1 }),
        row(4, 'xmp_mwg', display, { assignment: 'confirmed', alt_box: JSON.stringify([alt.x, alt.y, alt.w, alt.h]) }),
        row(5, 'detector', { x: 0.2, y: 0.85, w: 0.05, h: 0.05 }, { assignment: 'confirmed' })
      ],
      [
        det({ x: 0.41, y: 0.4, w: 0.1, h: 0.1 }),
        det({ x: 0.83, y: 0.05, w: 0.1, h: 0.1 }),
        det({ x: 0.61, y: 0.52, w: 0.18, h: 0.19 }),
        det({ x: 0.3, y: 0.0, w: 0.05, h: 0.05 })
      ]
    )
    expect(plan.update.map((u) => u.id).sort()).toEqual([1, 4])
    expect(plan.landmarks.map((l) => l.id)).toEqual([3])
    expect(plan.flip).toEqual([4])
    expect(plan.remove).toEqual([2])
    expect(plan.insert).toHaveLength(1)
  })

  it('seedNamedFaces creates confirmed faces by folded name and is idempotent', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    const files = Object.fromEntries(['0001_init.sql', '0002_faces.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))
    migrate(db, loadMigrations(files))
    core.sql = new Sql(db)
    const photo = Number(
      db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, orientation) VALUES ('u1', 'image', 'jpeg', 0, 0, 6)`).run()
        .lastInsertRowid
    )
    const regions = [
      { name: 'Kathryn Thornton', x: 0.1, y: 0.1, w: 0.1, h: 0.15 },
      { name: 'kathryn thornton ', x: 0.5, y: 0.1, w: 0.1, h: 0.15 },
      { name: null, x: 0.7, y: 0.6, w: 0.1, h: 0.1 }
    ]
    seedNamedFaces(photo, regions)
    seedNamedFaces(photo, regions)
    const faces = db.prepare('SELECT source, assignment, person_id, imported_name, alt_box FROM faces ORDER BY id').all() as {
      source: string
      assignment: string
      person_id: number | null
      alt_box: string | null
    }[]
    expect(faces).toHaveLength(3)
    expect(faces.every((f) => f.source === 'xmp_mwg' && f.alt_box)).toBe(true)
    expect(faces[0].assignment).toBe('confirmed')
    expect(faces[0].person_id).toBe(faces[1].person_id)
    expect(faces[2].assignment).toBe('none')
    expect(db.prepare('SELECT count(*) AS n FROM people').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT face_count, photo_count FROM people').get()).toEqual({ face_count: 2, photo_count: 1 })
    expect(db.prepare('SELECT face_count FROM photos').get()).toEqual({ face_count: 3 })
  })
})
