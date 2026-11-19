import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { ai } from '../src/ai/ctx'
import { openVectors, f32buf } from '../src/ai/vectors'
import { handlers as clipHandlers } from '../src/ai/features/clip'
import { scanNow, summary } from '../src/core/dupes/scan'
import { removePhotos } from '../src/core/dupes/store'
import { listGroups, mergeIntoKeepers, resolveGroups, setKeeper, trashPlan } from '../src/core/dupes/actions'
import { undo } from '../src/core/undo'

/** Catalog-level duplicate flow with a real AI-side clip index over an in-memory RPC pair. */

const APP = join(__dirname, '..')

function pair(): [Endpoint, Endpoint] {
  const a: ((m: unknown) => void)[] = []
  const b: ((m: unknown) => void)[] = []
  return [
    { post: (m) => queueMicrotask(() => b.forEach((cb) => cb(structuredClone(m)))), listen: (cb) => void a.push(cb) },
    { post: (m) => queueMicrotask(() => a.forEach((cb) => cb(structuredClone(m)))), listen: (cb) => void b.push(cb) }
  ]
}

function setup(): void {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const files = Object.fromEntries(
    ['0001_init.sql', '0004_dupes_semantic.sql', '0014_ai_quality.sql'].map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')])
  )
  migrate(db, loadMigrations(files))
  core.sql = new Sql(db)
  core.env = { userData: '/tmp', resources: join(APP, 'resources'), catalogDir: '/tmp', cacheDir: '/tmp', modelsDir: '/tmp', logsDir: '/tmp', dev: false }
  ai.vectors = openVectors(mkdtempSync(join(tmpdir(), 'ck-vec-')))
  const [ea, eb] = pair()
  core.ai.set(new RpcPeer(ea, {}))
  // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
  new RpcPeer(eb, clipHandlers)
  core.sql.q(`INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/lib', 'Library', 0)`).run()
  core.sql.q(`INSERT INTO folders(id, root_id, rel_path, name) VALUES (1, 1, '', '')`).run()
}

let seq = 0
function photo(p: { size: number; w: number; h: number; hash?: string; phash?: bigint; rgb?: number; taken?: number; rating?: number }): number {
  const id = Number(
    core.sql
      .q(
        `INSERT INTO photos(uuid, media_type, format, width, height, imported_at, updated_at, phash, dominant_rgb, taken_local, rating) VALUES (?, 'image', 'jpeg', ?, ?, 0, 0, ?, ?, ?, ?)`
      )
      .run(`u${++seq}`, p.w, p.h, p.phash ?? null, p.rgb ?? null, p.taken ?? null, p.rating ?? 0).lastInsertRowid
  )
  core.sql
    .q(
      `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id, content_hash) VALUES (1, ?, 'primary', ?, ?, 'jpg', ?, ?, 0, ?)`
    )
    .run(id, `p${id}.jpg`, `p${id}.jpg`, p.size, 1000 + id, p.hash ? Buffer.from(p.hash, 'hex') : null)
  return id
}

function embed(id: number, v: number[]): void {
  const n = Math.hypot(...v)
  ai.vectors
    .prepare('INSERT INTO image_embeddings(model_id, photo_id, dim, vec, created_at) VALUES (?,?,?,?,0)')
    .run('siglip2-base-224', id, v.length, f32buf(Float32Array.from(v, (x) => x / n)))
}

const kinds = () =>
  listGroups({ offset: 0, limit: 50 })
    .groups.map(
      (g) =>
        `${g.kind}:${g.members
          .map((m) => m.id)
          .sort((a, b) => a - b)
          .join('+')}`
    )
    .sort()
    .join(' ')

describe('duplicate groups on a catalog', () => {
  it('detects, keeps ids stable, honours keeper / not-duplicates, merges and plans trash', async () => {
    setup()
    const ph = 0x5a5a3c3c0f0f9696n
    const a = photo({ size: 5000, w: 4000, h: 3000, hash: 'aa11', phash: ph, rgb: 0x604030, rating: 3 })
    const b = photo({ size: 5000, w: 4000, h: 3000, hash: 'aa11', phash: ph, rgb: 0x604030 })
    const c = photo({ size: 1200, w: 2000, h: 1500, hash: 'cc33', phash: ph ^ 0b101n, rgb: 0x624232 })
    const d = photo({ size: 7000, w: 4000, h: 3000, phash: ~ph, rgb: 0x204060 })
    const e = photo({ size: 8100, w: 3000, h: 2000, phash: 0x0123456789abcdefn, taken: 1_000_000 })
    const f = photo({ size: 8200, w: 3000, h: 2000, phash: 0x7edcba9876543210n, taken: 1_060_000 })
    const g = photo({ size: 9999, w: 640, h: 480 })
    const h = photo({ size: 9999, w: 640, h: 480 })
    embed(e, [1, 0.1, 0])
    embed(f, [1, 0.12, 0])
    embed(d, [0, 1, 0])

    await scanNow()
    const first = kinds()
    expect(first, 'groups').toBe(`content:${a}+${b}+${c} exact:${a}+${b} near:${e}+${f} size:${g}+${h}`)
    const primary = core.sql.q('SELECT dup_group_id AS g FROM photos WHERE id = ?')
    const exactGroup = listGroups({ kind: 'exact', offset: 0, limit: 5 }).groups[0]
    expect((primary.get(a) as { g: number }).g === exactGroup.id, 'primary group is the exact group').toBe(true)
    expect(exactGroup.keeperId === a, 'keeper has more metadata').toBe(true)
    const s = summary()
    expect(s.groups === 4 && s.kinds.exact.reclaimable === 5000, 'summary').toBe(true)

    // Stable ids across rescans; manual keeper sticks.
    const before = listGroups({ offset: 0, limit: 50 })
      .groups.map((x) => x.id)
      .sort()
      .join(',')
    setKeeper(exactGroup.id, b)
    await scanNow()
    expect(
      listGroups({ offset: 0, limit: 50 })
        .groups.map((x) => x.id)
        .sort()
        .join(',') === before,
      'ids stable'
    ).toBe(true)
    expect(listGroups({ kind: 'exact', offset: 0, limit: 5 }).groups[0].keeperId === b, 'manual keeper kept').toBe(true)

    // Hiding or unhiding a member keeps the group and its manual keeper; listings leave the hidden member out.
    const content = listGroups({ kind: 'content', offset: 0, limit: 5 }).groups[0]
    setKeeper(content.id, b)
    const contentGroup = () => listGroups({ kind: 'content', offset: 0, limit: 5 }).groups[0]
    core.sql.q('UPDATE photos SET hidden = 1 WHERE id = ?').run(c)
    await scanNow()
    expect(contentGroup()).toMatchObject({ id: content.id, keeperId: b, keeperManual: true })
    expect(
      contentGroup()
        .members.map((x) => x.id)
        .sort((x, y) => x - y)
    ).toEqual([a, b])
    core.sql.q('UPDATE photos SET hidden = 0 WHERE id = ?').run(c)
    await scanNow()
    expect(contentGroup()).toMatchObject({ id: content.id, keeperId: b, keeperManual: true })
    expect(contentGroup().members).toHaveLength(3)
    // An automatic keeper that gets hidden is re-picked among the visible members.
    core.sql.q('UPDATE duplicate_groups SET keeper_manual = 0 WHERE id = ?').run(content.id)
    core.sql.q('UPDATE photos SET hidden = 1 WHERE id = ?').run(b)
    await scanNow()
    expect(contentGroup()).toMatchObject({ id: content.id, keeperManual: false })
    expect(contentGroup().keeperId).not.toBe(b)
    core.sql.q('UPDATE photos SET hidden = 0 WHERE id = ?').run(b)
    setKeeper(content.id, a)
    await scanNow()

    // Not duplicates suppresses re-proposal; undo reopens.
    const near = listGroups({ kind: 'near', offset: 0, limit: 5 }).groups[0]
    expect(resolveGroups({ groupIds: [near.id] }) === 1, 'resolved').toBe(true)
    await scanNow()
    expect(listGroups({ kind: 'near', offset: 0, limit: 5 }).total === 0, 'resolved group not re-proposed').toBe(true)
    await undo()
    expect(listGroups({ kind: 'near', offset: 0, limit: 5 }).total === 1, 'undo reopens').toBe(true)

    // Merge metadata into keeper b (rating 3 and a tag from a), then undo.
    const tag = Number(core.sql.q(`INSERT INTO tags(uuid, name, name_fold, path, created_at) VALUES ('t1', 'Trip', 'trip', 'Trip', 0)`).run().lastInsertRowid)
    core.sql.q(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', 0)`).run(a, tag)
    const m = await mergeIntoKeepers({ groupIds: [exactGroup.id] })
    const state = () => {
      const r = core.sql.q('SELECT rating FROM photos WHERE id = ?').get(b) as { rating: number }
      const t = core.sql.q('SELECT count(*) AS n FROM photo_tags WHERE photo_id = ?').get(b) as { n: number }
      return `rating=${r.rating}|tags=${t.n}`
    }
    expect(m.keepers === 1 && state() === 'rating=3|tags=1', 'merged').toBe(true)
    await undo()
    expect(state(), 'merge undone').toBe('rating=0|tags=0')

    // Trash plan: keepers of any targeted group survive (a keeps the content group, b the exact group).
    const plan = trashPlan({ filter: {} })
    const trash = new Set(plan.trash)
    expect(!trash.has(a) && !trash.has(b) && trash.has(c) && trash.size === 3, 'trash plan keeps every keeper').toBe(true)

    // Removing a photo dissolves groups below two members.
    removePhotos([g])
    expect(listGroups({ kind: 'size', offset: 0, limit: 5 }).total === 0, 'size group dissolved').toBe(true)
  }, 30_000)
})
