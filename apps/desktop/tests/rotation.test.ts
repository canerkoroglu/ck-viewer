import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { composeOrientation, normRotation, rotateBox, rotatePoint, rotatePoints, rotationBetween, swapsAxes } from '@shared/rotation'
import { storedToDisplay } from '../src/core/faces/geom'
import { core } from '../src/core/ctx'
import { openCatalog, openThumbs } from '../src/core/db'
import { flushAdoptions, noteSidecarOrientation, rotatePhotos, xmpOrientationTags } from '../src/core/rotation'
import { kpsFromBlob, kpsToBlob } from '../src/core/faces/state'
import { redo, undo } from '../src/core/undo'

const close = (a: number[], b: number[], eps = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps)

describe('rotation math', () => {
  it('normalises any angle to a clockwise quarter turn', () => {
    expect([0, 90, 180, 270, 360, -90, -180, 450, 89].map(normRotation)).toEqual([0, 90, 180, 270, 0, 270, 180, 90, 90])
    expect(swapsAxes(90)).toBe(true)
    expect(swapsAxes(-90)).toBe(true)
    expect(swapsAxes(180)).toBe(false)
  })

  it('composes EXIF orientations with a turn exactly like turning the displayed picture', () => {
    const pts: [number, number][] = [
      [0.1, 0.2],
      [0.7, 0.35],
      [0.5, 0.9]
    ]
    for (let o = 1; o <= 8; o++) {
      for (const r of [0, 90, 180, 270]) {
        const c = composeOrientation(o, r)
        for (const [u, v] of pts) expect(close(storedToDisplay(c, u, v), rotatePoint(r, ...storedToDisplay(o, u, v)))).toBe(true)
        expect(rotationBetween(o, c)).toBe(r)
      }
    }
    // A mirror is not a turn.
    expect(rotationBetween(1, 2)).toBeNull()
    expect(composeOrientation(null, 90)).toBe(6)
    expect(composeOrientation(6, 90)).toBe(3)
    expect(composeOrientation(8, 90)).toBe(1)
  })

  it('turns boxes and landmark points and comes back after four turns', () => {
    const b = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }
    const r = rotateBox(90, b)
    expect(close([r.x, r.y, r.w, r.h], [0.7, 0.1, 0.1, 0.3])).toBe(true)
    let t = b
    for (let i = 0; i < 4; i++) t = rotateBox(90, t)
    expect(close([t.x, t.y, t.w, t.h], [b.x, b.y, b.w, b.h])).toBe(true)
    expect(close(rotatePoints(270, rotatePoints(90, [0.1, 0.2, 0.3, 0.4])), [0.1, 0.2, 0.3, 0.4])).toBe(true)
  })
})

let tmp = ''

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-rotation-'))
  const userData = join(tmp, 'profile')
  core.env = {
    userData,
    resources: join(tmp, 'resources'),
    catalogDir: join(userData, 'catalog'),
    cacheDir: join(userData, 'cache'),
    modelsDir: join(userData, 'models'),
    logsDir: join(userData, 'logs'),
    dev: false
  }
  core.sql = openCatalog(core.env.catalogDir, join(userData, 'backups'), core.env.cacheDir)
  core.thumbs = openThumbs(core.env.cacheDir)
})

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true })
})

let seq = 0
function photo(mt: 'image' | 'video', w: number, h: number, orientation = 1): number {
  return Number(
    core.sql
      .q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, width, height, orientation, thumb_rev) VALUES (?,?,?,0,0,?,?,?,3)`)
      .run(`r${++seq}`, mt, mt === 'video' ? 'mov' : 'jpg', w, h, orientation).lastInsertRowid
  )
}

interface Row {
  rotation: number
  rotated_at: number | null
  width: number
  height: number
  user_rev: number
  thumb_rev: number
}
const row = (id: number) => core.sql.get<Row>('SELECT rotation, rotated_at, width, height, user_rev, thumb_rev FROM photos WHERE id = ?', id)!
const face = (id: number) =>
  core.sql.get<{ x: number; y: number; w: number; h: number; landmarks: Buffer }>('SELECT x, y, w, h, landmarks FROM faces WHERE photo_id = ?', id)!

describe('rotating photos in the catalog', () => {
  it('turns stills (size, faces, rendered pixels), skips videos, and undoes', async () => {
    const still = photo('image', 400, 300)
    const video = photo('video', 1920, 1080)
    const kps = [0.3, 0.3, 0.4, 0.3, 0.35, 0.35, 0.32, 0.4, 0.38, 0.4]
    const faceId = Number(
      core.sql
        .q(`INSERT INTO faces(photo_id, x, y, w, h, landmarks, source, created_at, updated_at) VALUES (?, 0.25, 0.25, 0.2, 0.2, ?, 'detector', 0, 0)`)
        .run(still, kpsToBlob(kps)).lastInsertRowid
    )
    core.thumbs
      .q(`INSERT INTO thumbnails(photo_id, tier, version, mime, width, height, data, last_access) VALUES (?, 320, 1, 'image/webp', 1, 1, x'00', 0)`)
      .run(still)
    const previewPath = join(core.env.cacheDir, 'previews', 'p.jpg')
    mkdirSync(join(core.env.cacheDir, 'previews'), { recursive: true })
    writeFileSync(previewPath, 'x')
    core.thumbs.q(`INSERT INTO previews(photo_id, version, path, bytes, last_access) VALUES (?, 2, ?, 1, 0)`).run(still, previewPath)
    core.thumbs.q(`INSERT INTO face_crops(face_id, data, created_at) VALUES (?, x'00', 0)`).run(faceId)

    expect(await rotatePhotos([still, video], { by: 90 }, 'Rotate')).toBe(1)
    const r = row(still)
    expect(r).toMatchObject({ rotation: 90, width: 300, height: 400, user_rev: 1, thumb_rev: 4 })
    expect(r.rotated_at).not.toBeNull()
    expect(row(video).rotation).toBe(0)
    const f = face(still)
    expect(close([f.x, f.y, f.w, f.h], [0.55, 0.25, 0.2, 0.2])).toBe(true)
    // Landmarks are stored as float32.
    expect(close(kpsFromBlob(f.landmarks)!, rotatePoints(90, kps), 1e-6)).toBe(true)
    // Pixels rendered at the old turn are gone and queued again.
    expect(core.thumbs.val('SELECT count(*) FROM thumbnails WHERE photo_id = ?', still)).toBe(0)
    expect(core.thumbs.val('SELECT count(*) FROM previews WHERE photo_id = ?', still)).toBe(0)
    expect(core.thumbs.val('SELECT count(*) FROM face_crops WHERE face_id = ?', faceId)).toBe(0)
    expect(existsSync(previewPath)).toBe(false)
    expect(core.sql.val(`SELECT status FROM processing_state WHERE task = 'thumb' AND photo_id = ?`, still)).toBe('pending')
    // The sidecar gets the combined orientation; never for photos that were not rotated in CK.
    expect(xmpOrientationTags(still)).toEqual({ Orientation: 6 })
    expect(xmpOrientationTags(video)).toBeNull()

    await rotatePhotos([still], { by: 90 }, 'Rotate')
    expect(row(still)).toMatchObject({ rotation: 180, width: 400, height: 300 })
    expect(xmpOrientationTags(still)).toEqual({ Orientation: 3 })

    await undo()
    expect(row(still)).toMatchObject({ rotation: 90, width: 300, height: 400 })
    await undo()
    expect(row(still)).toMatchObject({ rotation: 0, width: 400, height: 300 })
    const back = face(still)
    expect(close([back.x, back.y, back.w, back.h], [0.25, 0.25, 0.2, 0.2])).toBe(true)
    // Turned back to 0: the sidecar still says so (so another app's earlier turn does not linger).
    expect(xmpOrientationTags(still)).toEqual({ Orientation: 1 })
    await redo()
    expect(row(still).rotation).toBe(90)

    expect(await rotatePhotos([still], { to: 0 }, 'Reset')).toBe(1)
    expect(row(still)).toMatchObject({ rotation: 0, width: 400, height: 300 })
  })

  it('adopts a sidecar turn (e.g. from Lightroom) only while the photo was never rotated in CK', async () => {
    const fresh = photo('image', 600, 400, 1)
    noteSidecarOrientation(fresh, 1, 8)
    await flushAdoptions()
    expect(row(fresh)).toMatchObject({ rotation: 270, width: 400, height: 600, user_rev: 0 })

    // Rotated in CK since: the catalog wins over the sidecar.
    await rotatePhotos([fresh], { by: 90 }, 'Rotate')
    noteSidecarOrientation(fresh, 1, 6)
    await flushAdoptions()
    expect(row(fresh).rotation).toBe(0)

    // A mirrored sidecar orientation is not a turn.
    const mirrored = photo('image', 600, 400, 1)
    noteSidecarOrientation(mirrored, 1, 2)
    await flushAdoptions()
    expect(row(mirrored).rotation).toBe(0)
  })
})

describe('decoding a rotated photo', () => {
  it('applies the turn on top of the file orientation and reports the turned size', async () => {
    const { default: sharp } = await import('sharp')
    const { openDecoded } = await import('../src/media/decode')
    const file = join(tmp, 'wide.jpg')
    // 40×20 stored pixels shown upright by EXIF orientation 6 (20×40), then turned right once more (40×20).
    await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 200, g: 10, b: 10 } } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(file)
    const plain = await openDecoded({ path: file, ext: 'jpg', mt: 'image', orientation: 6 }, 512)
    const turned = await openDecoded({ path: file, ext: 'jpg', mt: 'image', orientation: 6, rotation: 90 }, 512)
    const size = async (o: typeof plain) => (await o.img.raw().toBuffer({ resolveWithObject: true })).info
    expect(await size(plain)).toMatchObject({ width: 20, height: 40 })
    expect(await size(turned)).toMatchObject({ width: 40, height: 20 })
    expect([turned.info.width, turned.info.height]).toEqual([plain.info.height, plain.info.width])
  })
})
