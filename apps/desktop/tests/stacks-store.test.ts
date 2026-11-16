import Database from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { closeQuery, idsOf, isCollapsed, openQuery, recollapse, stacksInQuery, windowOf } from '../src/core/query'
import { passNow } from '../src/core/stacks/scan'
import { createManual, expandedStacks, removeFromStack, setCover, stackForPhoto, summaryCounts, unstack } from '../src/core/stacks/store'
import { setSetting } from '../src/core/settings'
import { undo, redo } from '../src/core/undo'

/** Stacking pass + query collapse on an in-memory catalog (all migrations, whatever their numbers). */

const APP = join(__dirname, '..')

function setup(): void {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const dir = join(APP, 'migrations')
  // Other slices' not-yet-renumbered (9999_*) migrations would collide on the version; ours is found by name.
  const names = readdirSync(dir).filter((f) => f.endsWith('.sql') && (!f.startsWith('9999_') || f.endsWith('_stacks.sql')))
  const files = Object.fromEntries(names.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))
  migrate(db, loadMigrations(files))
  core.sql = new Sql(db)
  core.sql.q(`INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/lib', 'Library', 0)`).run()
  core.sql.q(`INSERT INTO folders(id, root_id, rel_path, name) VALUES (1, 1, '', ''), (2, 1, 'b', 'b')`).run()
}

const PH = 0x5a5a3c3c0f0f9696n
let seq = 0
function photo(p: {
  name: string
  folder?: number
  t?: number | null
  camera?: [string, string] | null
  phash?: bigint | null
  blur?: number | null
  rating?: number
  burst?: string
}): number {
  const ext = p.name.split('.').pop()!.toLowerCase()
  const mt = ['cr3', 'arw', 'nef', 'dng'].includes(ext) ? 'raw' : 'image'
  const id = Number(
    core.sql
      .q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, phash, blur_score, rating) VALUES (?,?,?,0,0,?,?,?,?)`)
      .run(`u${++seq}`, mt, ext, p.t ?? null, p.phash === undefined ? PH : p.phash, p.blur ?? null, p.rating ?? 0).lastInsertRowid
  )
  core.sql
    .q(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?, ?, 'primary', ?, ?, ?, 100, 0, 0)`)
    .run(p.folder ?? 1, id, p.name, p.name.toLowerCase(), ext)
  if (p.camera !== null) {
    const [make, model] = p.camera ?? ['Canon', 'EOS R5']
    core.sql
      .q(`INSERT INTO photo_metadata(photo_id, camera_make, camera_model, serial, extracted_with, extracted_at) VALUES (?,?,?,?, 'test', 0)`)
      .run(id, make, model, '42')
  }
  if (p.burst)
    core.sql
      .q(`INSERT INTO metadata_raw(photo_id, format, data) VALUES (?, 'json+deflate', ?)`)
      .run(id, deflateSync(Buffer.from(JSON.stringify({ BurstUUID: p.burst }))))
  return id
}

const signal = new AbortController().signal
async function ids(spec: Parameters<typeof openQuery>[0]): Promise<{ queryId: string; ids: number[]; total: number; photos: number }> {
  const r = await openQuery(spec, signal)
  return { queryId: r.queryId, ids: idsOf(r.queryId), total: r.total, photos: r.photos }
}
const ALL = { source: { kind: 'builtin' as const, key: 'all' as const }, sort: { key: 'taken' as const, dir: 'asc' as const } }

describe('stacks on a catalog', () => {
  it('pairs RAW+JPEG, finds bursts with the sharpest cover, collapses queries, and supports manual edits with undo', async () => {
    setup()
    // RAW+JPEG pair (and a lone JPEG in another folder with the same stem).
    const raw = photo({ name: 'IMG_1.CR3', t: 1_000_000, camera: ['Sony', 'A1'], phash: 0x0123456789abcdefn })
    const jpg = photo({ name: 'IMG_1.JPG', t: 1_000_000, camera: ['Sony', 'A1'], phash: 0x0123456789abcdefn })
    const other = photo({ name: 'IMG_1.JPG', folder: 2, t: 5_000_000, camera: ['Nikon', 'Z9'], phash: 0x7edcba9876543210n })
    // Burst of three (≤ 2 s apart, similar), the middle one sharpest; then a far-away shot.
    const b1 = photo({ name: 'B1.jpg', t: 2_000_000, blur: 120 })
    const b2 = photo({ name: 'B2.jpg', t: 2_000_500, blur: 480, phash: PH ^ 0b1011n })
    const b3 = photo({ name: 'B3.jpg', t: 2_001_200, blur: 90 })
    const lone = photo({ name: 'L.jpg', t: 2_010_000, blur: 500 })
    // iPhone burst identified by BurstUUID only (frames 4 s apart, different content).
    const i1 = photo({ name: 'I1.heic', t: 3_000_000, camera: ['Apple', 'iPhone 16'], phash: 1n, burst: 'AAAABBBB-1111' })
    const i2 = photo({ name: 'I2.heic', t: 3_004_000, camera: ['Apple', 'iPhone 16'], phash: ~1n, burst: 'AAAABBBB-1111' })
    // Faces decide the cover of bursts that have them.
    const f1 = photo({ name: 'F1.jpg', t: 4_000_000, blur: 900, camera: ['Fuji', 'X-T5'] })
    const f2 = photo({ name: 'F2.jpg', t: 4_001_000, blur: 100, camera: ['Fuji', 'X-T5'] })
    const face = core.sql.q(
      `INSERT INTO faces(photo_id, x, y, w, h, source, sharpness, eyes_sharpness, created_at, updated_at) VALUES (?, 0.4, 0.4, 0.2, 0.2, 'detector', ?, ?, 0, 0)`
    )
    face.run(f1, 50, 40)
    face.run(f2, 400, 600)

    await passNow()
    const pair = stackForPhoto(jpg)!
    expect(pair.kind).toBe('raw_jpeg')
    expect(pair.coverId).toBe(jpg)
    expect(pair.members.sort()).toEqual([jpg, raw].sort())
    expect(stackForPhoto(other)).toBeNull()
    const burst = stackForPhoto(b1)!
    expect(burst.kind).toBe('burst')
    expect(burst.coverId).toBe(b2)
    expect(burst.members.length).toBe(3)
    expect(stackForPhoto(lone)).toBeNull()
    expect(stackForPhoto(i1)?.members.sort()).toEqual([i1, i2].sort())
    expect(stackForPhoto(f1)?.coverId).toBe(f2)
    expect(summaryCounts().byKind).toEqual({ raw_jpeg: 1, burst: 3, manual: 0 })

    // Collapsed query: one tile per stack, at the cover's position.
    const all = await ids(ALL)
    expect(isCollapsed(all.queryId)).toBe(true)
    expect(all.ids).toEqual([jpg, b2, lone, i1, f2, other])
    expect(all.total).toBe(6)
    // The photo count ignores collapse, so it matches the sidebar's `library.counts` (11 photos in 6 tiles).
    expect(all.photos).toBe(11)
    const win = windowOf(all.queryId, 0, 10)
    expect(win[0]).toMatchObject({ id: jpg, stackKind: 'raw_jpeg', stackHead: true, stackCount: 2 })
    expect(win[2].stackId).toBeUndefined()

    // Inline expansion re-collapses the open query in place; members follow the head.
    const s = stackForPhoto(b1)!.id
    expandedStacks.add(s)
    expect(recollapse(all.queryId)).toBe(8)
    expect(idsOf(all.queryId).slice(0, 5)).toEqual([jpg, b2, b1, b3, lone])
    expect(windowOf(all.queryId, 2, 1)[0].stackOpen).toBe(true)
    expect(stacksInQuery(all.queryId).length).toBe(4)
    expandedStacks.clear()
    expect(recollapse(all.queryId)).toBe(6)
    closeQuery(all.queryId)

    // Filters that match only a non-cover member show that member as the head.
    const raws = await ids({ ...ALL, rules: { field: 'media_type', cmp: '=', value: 'raw' } })
    expect(raws.ids).toEqual([raw])
    // Stack source lists members, cover first; explicit id lists and "show both" are never collapsed.
    expect((await ids({ source: { kind: 'stack', id: s } })).ids).toEqual([b2, b1, b3])
    expect((await ids({ source: { kind: 'ids', ids: [b1, b2, b3] } })).ids.sort()).toEqual([b1, b2, b3].sort())
    await setSetting('grid.collapseStacks', false)
    expect((await ids(ALL)).total).toBe(11)
    expect((await ids({ ...ALL, collapseStacks: true })).total).toBe(6)
    await setSetting('grid.collapseStacks', true)

    // Re-running keeps stack ids; a manual cover survives automatic passes.
    setCover(b3)
    await passNow()
    expect(stackForPhoto(b1)).toMatchObject({ id: s, coverId: b3, coverManual: true })

    // Unstack: members stay unstacked after a pass; undo restores the stack.
    unstack([b1])
    expect(stackForPhoto(b2)).toBeNull()
    await passNow()
    expect(stackForPhoto(b2)).toBeNull()
    await undo()
    expect(stackForPhoto(b2)?.id).toBe(s)
    await redo()
    expect(stackForPhoto(b2)).toBeNull()

    // Manual stack from a selection; removing one of two members dissolves it.
    const m = createManual([lone, other], other)
    expect(stackForPhoto(lone)).toMatchObject({ id: m.stackId, kind: 'manual', coverId: other })
    await passNow()
    expect(stackForPhoto(lone)?.kind).toBe('manual')
    removeFromStack([lone])
    expect(stackForPhoto(other)).toBeNull()
    await undo()
    expect(stackForPhoto(other)?.id).toBe(m.stackId)

    // Setting: RAW cover for pairs.
    await setSetting('stacks.rawJpegCover', 'raw')
    await passNow()
    expect(stackForPhoto(jpg)).toMatchObject({ id: pair.id, coverId: raw })
  })
})
