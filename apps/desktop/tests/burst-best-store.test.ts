import Database from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, migrate, loadMigrations } from '../src/core/db'
import { passNow } from '../src/core/stacks/scan'
import { setCover, stackForPhoto } from '../src/core/stacks/store'
import { burstScope, pickBestPreview, pickBestShots, rescoreBursts } from '../src/core/stacks/best-store'
import { SHOT_TASK, storeShotSignals } from '../src/core/stacks/signals'
import { tilesFor } from '../src/core/tiles'
import { setSetting } from '../src/core/settings'
import { undo, redo } from '../src/core/undo'
import type { ShotFace } from '../src/media/shot'

/** Best shot per burst on an in-memory catalog: scoring after the stack pass, covers, Pick Best Shots + undo. */

const APP = join(__dirname, '..')

function setup(): void {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const dir = join(APP, 'migrations')
  const names = readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.startsWith('9999_'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))))
  core.sql = new Sql(db)
  core.sql.q(`INSERT INTO roots(id, current_path, display_name, created_at) VALUES (1, '/lib', 'Library', 0)`).run()
  core.sql.q(`INSERT INTO folders(id, root_id, rel_path, name) VALUES (1, 1, '', '')`).run()
}

const PH = 0x5a5a3c3c0f0f9696n
let seq = 0
function photo(name: string, t: number, p: { blur?: number; camera?: string; under?: number; over?: number } = {}): number {
  const ext = name.split('.').pop()!.toLowerCase()
  const mt = ext === 'cr3' ? 'raw' : 'image'
  const id = Number(
    core.sql
      .q(
        `INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, phash, blur_score, exposure_under, exposure_over)
         VALUES (?,?,?,0,0,?,?,?,?,?)`
      )
      .run(`u${++seq}`, mt, ext, t, PH, p.blur ?? null, p.under ?? null, p.over ?? null).lastInsertRowid
  )
  core.sql
    .q(`INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (1, ?, 'primary', ?, ?, ?, 100, 0, 0)`)
    .run(id, name, name.toLowerCase(), ext)
  core.sql
    .q(`INSERT INTO photo_metadata(photo_id, camera_make, camera_model, serial, extracted_with, extracted_at) VALUES (?, 'Canon', ?, '1', 'test', 0)`)
    .run(id, p.camera ?? 'R5')
  return id
}

const face = (open: boolean, sharpness: number): ShotFace => ({
  x: 0.4,
  y: 0.3,
  w: 0.2,
  h: 0.25,
  quality: 0.6,
  leftEye: open ? 0.3 : 0.08,
  rightEye: open ? 0.31 : 0.09,
  sharpness
})
const measure = (id: number, center: number, faces: ShotFace[] | null = null) => storeShotSignals(id, { center, peak: center, motion: 0.2, faces })
const flagOf = (id: number) => core.sql.val<string | null>('SELECT flag FROM photos WHERE id = ?', id) ?? null

describe('burst best shots on a catalog', () => {
  it('scores bursts after the stack pass, keeps covers on the best shot, and picks best shots undoably', async () => {
    setup()
    // Landscape burst: b2 has the sharpest centre although b1 has the best whole-image blur score.
    const b1 = photo('B1.jpg', 1_000_000, { blur: 900 })
    const b2 = photo('B2.jpg', 1_000_500, { blur: 300 })
    const b3 = photo('B3.jpg', 1_001_000, { blur: 200, over: 0.9 })
    // People burst on another camera: p1 is sharper but blinks.
    const p1 = photo('P1.jpg', 2_000_000, { blur: 900, camera: 'R6' })
    const p2 = photo('P2.jpg', 2_000_400, { blur: 200, camera: 'R6' })
    const p3 = photo('P3.jpg', 2_000_800, { blur: 100, camera: 'R6' })
    // RAW+JPEG frames in a burst: the pair is one frame (only its RAW is measured: gaps come from the RAW).
    const rj = photo('R1.JPG', 3_000_000, { blur: 100, camera: 'R7' })
    const rr = photo('R1.CR3', 3_000_000, { camera: 'R7' })
    const r2 = photo('R2.JPG', 3_000_500, { blur: 400, camera: 'R7' })
    for (const [id, c] of [
      [b1, 100],
      [b2, 400],
      [b3, 380]
    ])
      measure(id, c)
    measure(p1, 500, [face(false, 500)])
    measure(p2, 300, [face(true, 450)])
    measure(p3, 100, [face(true, 100)])
    measure(rr, 900)
    measure(r2, 300)

    await passNow()
    const land = stackForPhoto(b1)!
    expect(land.kind).toBe('burst')
    expect(land.bestId).toBe(b2)
    expect(land.coverId).toBe(b2)
    expect(land.bestReasons).toContain('sharpest')
    expect(land.scores.map((s) => s.photoId).sort()).toEqual([b1, b2, b3].sort())
    expect(land.scores.find((s) => s.photoId === b3)!.components.exposure).toBeCloseTo(0.1)
    const people = stackForPhoto(p1)!
    expect(people.bestId).toBe(p2)
    expect(people.coverId).toBe(p2)
    expect(people.bestReasons).toContain('eyesOpen')
    const raws = stackForPhoto(rj)!
    expect(raws.members.length).toBe(3)
    expect(raws.bestId).toBe(rj)
    expect(raws.coverId).toBe(rj)
    // Both files of the best frame carry the badge; tiles of other photos don't.
    const tiles = tilesFor([rj, rr, r2, b2, b1])
    expect(tiles.get(rj)!.best).toBeDefined()
    expect(tiles.get(rr)!.best).toBeDefined()
    expect(tiles.get(r2)!.best).toBeUndefined()
    expect(tiles.get(b2)!.best).toContain('sharpest')
    expect(tiles.get(b1)!.best).toBeUndefined()
    // Every non-video burst member was queued for measuring.
    expect(core.sql.val<number>(`SELECT count(*) FROM processing_state WHERE task = ?`, SHOT_TASK)).toBe(9)
    // Rescoring again changes nothing.
    expect(rescoreBursts()).toEqual([])

    // A hand-set cover is never replaced; new signals move the automatic cover.
    setCover(b3)
    measure(p3, 100, [face(true, 900)])
    rescoreBursts()
    expect(stackForPhoto(b1)).toMatchObject({ coverId: b3, coverManual: true, bestId: b2 })
    expect(stackForPhoto(p1)).toMatchObject({ coverId: p3, bestId: p3 })
    measure(p3, 100, [face(true, 100)])
    rescoreBursts()

    // Off: covers go back to the sharpest frame (face focus, else blur score).
    await setSetting('stacks.bestAsCover', false)
    await passNow()
    expect(stackForPhoto(p1)).toMatchObject({ coverId: p1, bestId: p2 })

    // Pick Best Shots for every burst: counts first, then covers + rejects in one undo step.
    const all = burstScope(null)
    expect(all.length).toBe(3)
    // People burst (p1 → p2) and RAW burst (blur-sharpest R2 → the R1 pair) change; the landscape cover is hand-set.
    expect(stackForPhoto(rj)?.coverId).toBe(r2)
    expect(pickBestPreview(all)).toEqual({ bursts: 3, covers: 2, skippedManual: 1, rejects: 3, unscored: 0 })
    core.sql.q(`UPDATE photos SET flag = 'pick' WHERE id = ?`).run(p3)
    expect(pickBestPreview(burstScope([p1]))).toEqual({ bursts: 1, covers: 1, skippedManual: 0, rejects: 1, unscored: 0 })
    const r = await pickBestShots(all, true)
    expect(r).toMatchObject({ count: 2, undoable: true })
    expect(stackForPhoto(p1)).toMatchObject({ coverId: p2, coverManual: true })
    expect(stackForPhoto(rj)?.coverId).toBe(rj)
    expect([flagOf(p1), flagOf(p2), flagOf(p3), flagOf(r2), flagOf(b1)]).toEqual(['reject', null, 'pick', 'reject', null])
    // The pass keeps the picked cover (chosen while automatic best covers are off).
    await passNow()
    expect(stackForPhoto(p1)?.coverId).toBe(p2)
    await undo()
    expect(stackForPhoto(p1)).toMatchObject({ coverId: p1, coverManual: false })
    expect([flagOf(p1), flagOf(r2)]).toEqual([null, null])
    await redo()
    expect(stackForPhoto(p1)?.coverId).toBe(p2)
    expect(flagOf(p1)).toBe('reject')
    // Nothing left to do.
    expect(await pickBestShots(burstScope([p1]), false)).toMatchObject({ count: 0, undoable: false })
    await setSetting('stacks.bestAsCover', true)
  })
})
