import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { FACE_THRESHOLD_PRESETS } from '@shared/contract/people'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { setSetting } from '../src/core/settings'
import { undo } from '../src/core/undo'
import { thresholds } from '../src/core/faces/state'
import { recognize } from '../src/core/faces/recognize'
import { dismissMerge, mergeSuggestions } from '../src/core/faces/merge-suggest'
import { dropPhotos, mergeClusters } from '../src/core/faces/ops'

/**
 * People features against a real catalog schema with a scripted AI process: custom recognition thresholds, merge
 * suggestions and their exclusions, photos dropped onto a person, merging unknown groups.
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

/** Scripted AI responses (per test). */
const ai = {
  match: new Map<number, { personId: number; score: number }[]>(),
  pairs: [] as [number, number, number][],
  minScore: null as number | null
}

let db: Database.Database
let nextPhoto = 1

function photo(): number {
  return Number(
    db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local) VALUES (?, 'image', 'jpeg', 0, 0, 0)`).run(`p${nextPhoto++}`)
      .lastInsertRowid
  )
}

function face(photoId: number, o: { person?: number | null; assignment?: string; cluster?: number | null; x?: number } = {}): number {
  return Number(
    db
      .prepare(
        `INSERT INTO faces(photo_id, x, y, w, h, source, embedder_id, person_id, assignment, cluster_id, quality, created_at, updated_at)
         VALUES (?, ?, 0.1, 0.1, 0.1, 'detector', 'sface-2021dec', ?, ?, ?, 0.9, 0, 0)`
      )
      .run(photoId, o.x ?? 0.1, o.person ?? null, o.assignment ?? 'none', o.cluster ?? null).lastInsertRowid
  )
}

function personRow(name: string): number {
  return Number(
    db.prepare(`INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES (?, ?, ?, 0, 0)`).run(name, name, name.toLowerCase()).lastInsertRowid
  )
}

const faceRow = (id: number) =>
  db.prepare('SELECT person_id, assignment, suggested_person_id, cluster_id FROM faces WHERE id = ?').get(id) as {
    person_id: number | null
    assignment: string
    suggested_person_id: number | null
    cluster_id: number | null
  }

beforeAll(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ck-people-'))
  core.env = { userData: tmp, resources: join(APP, 'resources'), catalogDir: tmp, cacheDir: tmp, modelsDir: join(tmp, 'models'), logsDir: tmp, dev: false }
  const [coreEnd, aiEnd] = pair()
  // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
  new RpcPeer(aiEnd, {
    'faces.match': (p: { faceIds: number[] }) => p.faceIds.map((faceId) => ({ faceId, cands: ai.match.get(faceId) ?? [] })),
    'faces.incremental': () => [],
    'faces.prototypes': () => 0,
    'faces.deletePrototypes': () => undefined,
    'faces.personPairs': (p: { minScore: number }) => {
      ai.minScore = p.minScore
      return ai.pairs
    }
  })
  core.ai.set(new RpcPeer(coreEnd, {}))
})

beforeEach(async () => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(
    ['0001_init.sql', '0002_faces.sql', '0013_people_merge.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')])
  )
  migrate(db, loadMigrations(files))
  core.sql = new Sql(db)
  for (const [k, v] of Object.entries({ 'faces.enabled': true, 'faces.highAccuracy': false, 'faces.encryptVectors': false }))
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES (?,?,0)').run(k, JSON.stringify(v))
  ai.match.clear()
  ai.pairs = []
  ai.minScore = null
  // Also drops the settings cache of the previous catalog.
  await setSetting('faces.preset', 'balanced')
})

describe('recognition thresholds', () => {
  it('custom thresholds change the auto-assign decision; presets keep their table values', async () => {
    const alice = personRow('Alice')
    for (let i = 0; i < 3; i++) face(photo(), { person: alice, assignment: 'confirmed' })
    const open = face(photo())
    ai.match.set(open, [{ personId: alice, score: 0.47 }])

    // Balanced SFace: auto at 0.45 → automatic.
    await recognize([open])
    expect(faceRow(open)).toMatchObject({ assignment: 'auto', person_id: alice })

    // Custom auto threshold 0.5 → the same score only suggests.
    const custom = { 'auraface-v1': FACE_THRESHOLD_PRESETS['auraface-v1'].balanced, 'sface-2021dec': { auto: 0.5, suggest: 0.4, cluster: 0.42 } }
    await setSetting('faces.thresholds', custom)
    await setSetting('faces.preset', 'custom')
    expect(thresholds('sface-2021dec')).toEqual({ auto: 0.5, suggest: 0.4, cluster: 0.42 })
    await recognize([open])
    expect(faceRow(open)).toMatchObject({ assignment: 'suggested', person_id: null, suggested_person_id: alice })

    // Custom suggest above the score → no match at all.
    await setSetting('faces.thresholds', { ...custom, 'sface-2021dec': { auto: 0.6, suggest: 0.55, cluster: 0.42 } })
    await recognize([open])
    expect(faceRow(open)).toMatchObject({ assignment: 'none', suggested_person_id: null })

    // A preset ignores the stored custom numbers.
    await setSetting('faces.preset', 'loose')
    expect(thresholds('sface-2021dec')).toEqual(FACE_THRESHOLD_PRESETS['sface-2021dec'].loose)
    await recognize([open])
    expect(faceRow(open)).toMatchObject({ assignment: 'auto', person_id: alice })

    // Suggest above auto is rejected.
    await expect(setSetting('faces.thresholds', { ...custom, 'sface-2021dec': { auto: 0.4, suggest: 0.5, cluster: 0.42 } })).rejects.toThrow()
  })
})

describe('merge suggestions', () => {
  it('suggest close people, excluding dismissed, rejected and co-occurring pairs', async () => {
    const [a, b, c, d, e] = ['Ann', 'Anne', 'Bea', 'Cleo', 'Dan'].map(personRow)
    const fa = face(photo(), { person: a, assignment: 'confirmed' })
    face(photo(), { person: b, assignment: 'confirmed' })
    face(photo(), { person: e, assignment: 'confirmed' })
    // c and d appear in one photo: never the same person.
    const together = photo()
    face(together, { person: c, assignment: 'confirmed', x: 0.1 })
    face(together, { person: d, assignment: 'confirmed', x: 0.5 })
    // A face of a was explicitly rejected for e.
    db.prepare('INSERT INTO face_rejections(face_id, person_id, created_at) VALUES (?,?,0)').run(fa, e)
    ai.pairs = [
      [a, b, 0.62],
      [a, e, 0.6],
      [c, d, 0.58],
      [b, e, 0.5]
    ]

    let s = await mergeSuggestions(undefined, 20)
    expect(ai.minScore).toBe(FACE_THRESHOLD_PRESETS['sface-2021dec'].balanced.auto)
    expect(s.map((x) => [x.a.id, x.b.id].sort())).toEqual([
      [a, b],
      [b, e]
    ])
    expect(s[0].confidence).toBeGreaterThan(0.5)

    // "Not the same person" persists and is undoable.
    dismissMerge(e, b)
    expect(db.prepare('SELECT a, b FROM person_not_same').all()).toEqual([{ a: b, b: e }])
    s = await mergeSuggestions(undefined, 20)
    expect(s.map((x) => [x.a.id, x.b.id].sort())).toEqual([[a, b]])
    expect(await mergeSuggestions(e, 20)).toEqual([])
    await undo()
    expect((await mergeSuggestions(e, 20)).map((x) => [x.a.id, x.b.id].sort())).toEqual([[b, e]])
  })
})

describe('photos dropped onto a person', () => {
  it('assigns only a single open face; everything else is left for the user to pick', async () => {
    const ann = personRow('Ann')
    const bob = personRow('Bob')
    const one = photo()
    const lone = face(one)
    const alsoNamed = photo()
    face(alsoNamed, { person: bob, assignment: 'confirmed', x: 0.1 })
    const single = face(alsoNamed, { x: 0.5 })
    const two = photo()
    const t1 = face(two, { x: 0.1 })
    const t2 = face(two, { x: 0.5 })
    const none = photo()
    const rejectedPhoto = photo()
    const rejected = face(rejectedPhoto)
    db.prepare('INSERT INTO face_rejections(face_id, person_id, created_at) VALUES (?,?,0)').run(rejected, ann)
    const already = photo()
    face(already, { person: ann, assignment: 'confirmed' })

    const r = await dropPhotos(ann, [one, alsoNamed, two, none, rejectedPhoto, already])
    expect(r).toEqual({ assigned: 2, already: 1, ambiguous: [two, none, rejectedPhoto] })
    expect(faceRow(lone)).toMatchObject({ person_id: ann, assignment: 'confirmed' })
    expect(faceRow(single)).toMatchObject({ person_id: ann, assignment: 'confirmed' })
    for (const id of [t1, t2, rejected]) expect(faceRow(id)).toMatchObject({ person_id: null, assignment: 'none' })

    await undo()
    expect(faceRow(lone)).toMatchObject({ person_id: null, assignment: 'none' })
  })
})

describe('merging unknown groups', () => {
  it('moves members into one locked group, undoably', async () => {
    const mk = () => Number(db.prepare(`INSERT INTO face_clusters(model_id, size, updated_at) VALUES ('sface-2021dec', 0, 0)`).run().lastInsertRowid)
    const g1 = mk()
    const g2 = mk()
    const f1 = [face(photo(), { cluster: g1 }), face(photo(), { cluster: g1 }), face(photo(), { cluster: g1 })]
    const f2 = [face(photo(), { cluster: g2 }), face(photo(), { cluster: g2 }), face(photo(), { cluster: g2 })]
    await mergeClusters([g1, g2], g1)
    for (const id of [...f1, ...f2]) expect(faceRow(id).cluster_id).toBe(g1)
    expect(db.prepare('SELECT id, size, locked FROM face_clusters').all()).toEqual([{ id: g1, size: 6, locked: 1 }])
    await undo()
    for (const id of f2) expect(faceRow(id).cluster_id).toBe(g2)
    expect(db.prepare('SELECT id, size, locked FROM face_clusters ORDER BY id').all()).toEqual([
      { id: g1, size: 3, locked: 0 },
      { id: g2, size: 3, locked: 0 }
    ])
  })
})
