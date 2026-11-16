import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { ai } from '../src/ai/ctx'
import { openVectors } from '../src/ai/vectors'
import * as aiFaces from '../src/ai/features/faces'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate, openThumbs } from '../src/core/db'
import { enqueue } from '../src/core/scheduler'
import { putAnalysis } from '../src/core/photos'
import { undo } from '../src/core/undo'
import { indexNow } from '../src/core/faces/pipeline'
import { createPerson, nameCluster } from '../src/core/faces/ops'
import { seedNamedFaces } from '../src/core/faces/seed'
import { focusRows } from '../src/core/faces/queries'

/**
 * End-to-end Core ↔ AI face flow on fixture photos with in-memory peers: detect + embed (SFace, encrypted vectors),
 * naming, recognition across photos of the same crew, imported-region merging, undo, focus check rows.
 */

const APP = resolve(__dirname, '..')
const LIB = join(APP, '.cache/fixtures/library')

function find(name: string, dir = LIB): string {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) {
      const r = find(name, p)
      if (r) return r
    } else if (e === name) return p
  }
  return ''
}

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

const KEY = new Uint8Array(32).map((_, i) => 255 - i)
const PHOTOS = ['sts061-05-031.jpg', 'sts061-11-004.jpg', 'sts062-16-004.jpg']
const ids: number[] = []

type FaceRow = {
  id: number
  photo_id: number
  source: string
  assignment: string
  person_id: number | null
  suggested_person_id: number | null
  embedder_id: string | null
  landmarks: Buffer | null
}
const facesOf = (photo: number) => core.sql.q('SELECT * FROM faces WHERE photo_id = ? ORDER BY x').all(photo) as FaceRow[]

beforeAll(async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ck-faces-'))
  core.env = { userData: tmp, resources: join(APP, 'resources'), catalogDir: tmp, cacheDir: tmp, modelsDir: join(tmp, 'models'), logsDir: tmp, dev: false }
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(
    ['0001_init.sql', '0002_faces.sql', '0013_people_merge.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')])
  )
  migrate(db, loadMigrations(files))
  core.sql = new Sql(db)
  core.thumbs = openThumbs(tmp)
  for (const [k, v] of Object.entries({ 'faces.enabled': true, 'faces.highAccuracy': false, 'faces.encryptVectors': true }))
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES (?,?,0)').run(k, JSON.stringify(v))

  // AI process in-memory: vectors DB + main peer that hands out the keychain key.
  ai.vectors = openVectors(tmp)
  const [mainA, mainB] = pair()
  ai.main = new RpcPeer(mainA, {})
  new RpcPeer(mainB, { 'main.vectorKey': () => KEY })
  aiFaces.init()
  const [coreEnd, aiEnd] = pair()
  new RpcPeer(aiEnd, aiFaces.handlers)
  core.ai.set(new RpcPeer(coreEnd, {}))

  const root = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', 0)`).run(LIB).lastInsertRowid)
  for (const name of PHOTOS) {
    const path = find(name)
    const rel = path
      .slice(LIB.length + 1)
      .split('/')
      .slice(0, -1)
      .join('/')
    const folder =
      (db.prepare('SELECT id FROM folders WHERE root_id = ? AND rel_path = ?').get(root, rel) as { id: number } | undefined)?.id ??
      Number(db.prepare('INSERT INTO folders(root_id, rel_path, name) VALUES (?,?,?)').run(root, rel, rel).lastInsertRowid)
    const { data, info } = await sharp(path).rotate().resize(1280, 1280, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const id = Number(
      db
        .prepare(`INSERT INTO photos(uuid, media_type, format, width, height, imported_at, updated_at, taken_local) VALUES (?, 'image', 'jpeg', ?, ?, 0, 0, ?)`)
        .run(name, info.width, info.height, ids.length * 10_000).lastInsertRowid
    )
    db.prepare(
      `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?,?, 'primary', ?, ?, 'jpg', 1, 0, 0)`
    ).run(folder, id, name, name.toLowerCase())
    putAnalysis(id, { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) })
    ids.push(id)
  }
}, 60000)

describe('face pipeline (Core ↔ AI)', () => {
  it('detects, embeds with encrypted vectors, and stores quality + focus', async () => {
    enqueue('faces', [ids[0]])
    expect(await indexNow([ids[0]])).toEqual([ids[0]])
    const faces = facesOf(ids[0])
    expect(faces.length).toBeGreaterThanOrEqual(6)
    expect(faces.every((f) => f.embedder_id === 'sface-2021dec' && f.landmarks?.byteLength === 40)).toBe(true)
    const v = ai.vectors.prepare('SELECT count(*) AS n, sum(enc) AS e FROM face_embeddings').get() as { n: number; e: number }
    expect(v).toEqual({ n: faces.length, e: faces.length })
    const [row] = focusRows([ids[0]])
    expect(row.faces.length).toBe(faces.length)
    expect(row.faces.every((f) => f.eyes.length === 2 && f.focus !== null && f.focus > 0)).toBe(true)
    expect((core.sql.q('SELECT face_count FROM photos WHERE id = ?').get(ids[0]) as { face_count: number }).face_count).toBe(faces.length)
  }, 60000)

  it('recognises the same crew in another photo, not a different crew', async () => {
    const named = facesOf(ids[0])
    for (let i = 0; i < named.length; i++) await createPerson(`Astronaut ${i + 1}`, [named[i].id])
    enqueue('faces', [ids[1], ids[2]])
    await indexNow([ids[1], ids[2]])
    const same = facesOf(ids[1])
    const other = facesOf(ids[2])
    const matched = same.filter((f) => f.suggested_person_id ?? f.person_id)
    expect(matched.length).toBeGreaterThanOrEqual(Math.min(5, same.length - 1))
    // Same-photo constraint: one face per person per photo.
    const persons = matched.map((f) => f.suggested_person_id ?? f.person_id)
    expect(new Set(persons).size).toBe(persons.length)
    // Only one confirmed face per person → suggestions, never automatic assignments.
    expect(same.every((f) => f.assignment !== 'auto')).toBe(true)
    expect(other.filter((f) => f.suggested_person_id ?? f.person_id).length).toBeLessThanOrEqual(1)
  }, 60000)

  it('undoes a naming', async () => {
    const before = (core.sql.q('SELECT count(*) AS n FROM people').get() as { n: number }).n
    await undo()
    expect((core.sql.q('SELECT count(*) AS n FROM people').get() as { n: number }).n).toBe(before - 1)
  })

  it('merges imported regions with detections and keeps the confirmed name', async () => {
    const det = facesOf(ids[2])[0]
    // A looser hand-drawn region around the first detected face of the STS-62 photo.
    const f = core.sql.q('SELECT x, y, w, h FROM faces WHERE id = ?').get(det.id) as { x: number; y: number; w: number; h: number }
    core.sql.q('DELETE FROM faces WHERE photo_id = ?').run(ids[2])
    seedNamedFaces(ids[2], [{ name: 'Imported Person', x: f.x - f.w * 0.1, y: f.y - f.h * 0.15, w: f.w * 1.2, h: f.h * 1.3 }])
    enqueue('faces', [ids[2]], true)
    await indexNow([ids[2]])
    const rows = facesOf(ids[2])
    const imported = rows.filter((r) => r.source === 'xmp_mwg')
    expect(imported).toHaveLength(1)
    expect(imported[0].assignment).toBe('confirmed')
    expect(imported[0].embedder_id).toBe('sface-2021dec')
    const merged = core.sql.q('SELECT x, w FROM faces WHERE id = ?').get(imported[0].id) as { x: number; w: number }
    expect(merged.x).toBeCloseTo(f.x, 3)
    expect(merged.w).toBeCloseTo(f.w, 3)
    expect(rows.filter((r) => r.source === 'detector').length).toBe(rows.length - 1)
    const proto = ai.vectors.prepare('SELECT count(*) AS n FROM person_prototypes WHERE person_id = ?').get(imported[0].person_id) as { n: number }
    expect(proto.n).toBeGreaterThan(0)
  }, 60000)

  it('names a cluster, leaving deselected outliers out', async () => {
    const free = (
      core.sql.q(`SELECT id FROM faces WHERE person_id IS NULL AND assignment IN ('none','suggested') ORDER BY id LIMIT 4`).all() as { id: number }[]
    ).map((r) => r.id)
    const cid = Number(core.sql.q(`INSERT INTO face_clusters(model_id, size, updated_at) VALUES ('sface-2021dec', 4, 0)`).run().lastInsertRowid)
    for (const id of free) core.sql.q('UPDATE faces SET cluster_id = ? WHERE id = ?').run(cid, id)
    const person = await nameCluster(cid, { name: 'Cluster Person' }, [free[3]])
    const named = core.sql.q(`SELECT count(*) AS n FROM faces WHERE person_id = ? AND assignment = 'confirmed'`).get(person) as { n: number }
    expect(named.n).toBe(3)
    expect(core.sql.q('SELECT 1 AS ok FROM face_rejections WHERE face_id = ? AND person_id = ?').get(free[3], person)).toEqual({ ok: 1 })
    expect(core.sql.q('SELECT id FROM face_clusters WHERE id = ?').get(cid)).toBeUndefined()
  }, 60000)
})
