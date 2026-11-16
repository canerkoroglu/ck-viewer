import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { openCatalog, openThumbs } from '../src/core/db'
import { scanRoot } from '../src/core/scanner'

/**
 * Scanner lifecycle against a real temporary catalog (migrations via openCatalog) and a real folder tree:
 * add → unchanged rescan → modify → rename → move → copy → delete → folder removed → folder re-added → root offline.
 * User data (rating, label, title) must survive every step and a photo keeps its id across renames/moves.
 */

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

interface FileRow {
  rel: string
  role: string
  status: string
  photo_id: number | null
  size: number
  missing_since: number | null
}
interface PhotoRow {
  id: number
  rating: number
  color_label: string | null
  title: string | null
  thumb_rev: number
}

let tmp = ''
let lib = ''
let rootId = 0
const mediaCalls: string[] = []

let mediaPeer: RpcPeer | null = null

/** Typed reads: the SQL text declares the row shape `T` (single cast point for this file). */
const all = <T>(sql: string, ...params: unknown[]): T[] => core.sql.q(sql).all(...params) as T[]
const first = <T>(sql: string, ...params: unknown[]): T | undefined => all<T>(sql, ...params)[0]

const files = () =>
  all<FileRow>(
    `SELECT CASE fo.rel_path WHEN '' THEN f.name ELSE fo.rel_path || '/' || f.name END AS rel, f.role, f.status, f.photo_id, f.size, f.missing_since
     FROM files f JOIN folders fo ON fo.id = f.folder_id ORDER BY rel`
  )
const file = (rel: string): FileRow | undefined => files().find((f) => f.rel === rel)
const photoIdOf = (rel: string): number => {
  const id = file(rel)?.photo_id
  if (id == null) throw new Error(`no photo for ${rel}`)
  return id
}
const photo = (id: number) => first<PhotoRow>('SELECT id, rating, color_label, title, thumb_rev FROM photos WHERE id = ?', id)
const photoCount = () => first<{ n: number }>('SELECT count(*) AS n FROM photos')?.n
const folder = (rel: string) =>
  first<{ status: string; photo_count: number }>('SELECT status, photo_count FROM folders WHERE root_id = ? AND rel_path = ?', rootId, rel)
const rootStatus = () => first<{ status: string }>('SELECT status FROM roots WHERE id = ?', rootId)?.status

/** Small distinct JPEG/PNG; `seed` changes both pixels and byte size. */
async function image(path: string, seed: number, format: 'jpeg' | 'png' = 'jpeg'): Promise<void> {
  const img = sharp({
    create: { width: 40 + seed * 8, height: 30 + seed * 4, channels: 3, background: { r: (seed * 53) % 256, g: (seed * 97) % 256, b: 128 } }
  })
  writeFileSync(path, await (format === 'png' ? img.png() : img.jpeg({ quality: 80 })).toBuffer())
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-scan-it-'))
  lib = join(tmp, 'lib')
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

  // Media stand-in: only the two calls the scanner can make (EXIF thumbnail rotation, Live Photo identifiers).
  const [coreEnd, mediaEnd] = pair()
  mediaPeer = new RpcPeer(mediaEnd, {
    orientJpegs: (p: { items: { jpeg: Uint8Array }[] }) => {
      mediaCalls.push('orientJpegs')
      return p.items.map((i) => i.jpeg)
    },
    liveIds: (p: { paths: string[] }) => {
      mediaCalls.push('liveIds')
      return p.paths.map(() => null)
    }
  })
  core.media.set(new RpcPeer(coreEnd, {}))

  mkdirSync(join(lib, 'a'), { recursive: true })
  mkdirSync(join(lib, 'b/deep'), { recursive: true })
  await image(join(lib, 'top.jpg'), 1)
  await image(join(lib, 'a/one.jpg'), 2)
  await image(join(lib, 'a/two.jpg'), 3)
  await image(join(lib, 'b/three.png'), 4, 'png')
  await image(join(lib, 'b/deep/four.jpg'), 5)
  writeFileSync(join(lib, 'a/one.jpg.xmp'), '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
  // Ignored: non-media, hidden, AppleDouble.
  writeFileSync(join(lib, 'a/notes.txt'), 'not a photo')
  await image(join(lib, 'a/.hidden.jpg'), 6)
  writeFileSync(join(lib, 'a/._one.jpg'), 'resource fork')
  rootId = Number(core.sql.q(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', 0)`).run(lib).lastInsertRowid)
})

afterAll(() => {
  core.media.clear()
  mediaPeer?.failAll('UNAVAILABLE', 'test finished')
  core.sql?.db.close()
  core.thumbs?.db.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

describe('scanner lifecycle on a temporary library (steps run in order)', () => {
  let one = 0
  let two = 0
  let four = 0

  it('first scan registers every photo once, links the sidecar and skips non-media/hidden files', async () => {
    const stats = await scanRoot(rootId)
    expect(stats).toMatchObject({ added: 5, updated: 0, moved: 0, missing: 0, folders: 4 })
    expect(files().map((f) => `${f.rel}:${f.role}:${f.status}`)).toEqual([
      'a/one.jpg:primary:present',
      'a/one.jpg.xmp:sidecar_xmp:present',
      'a/two.jpg:primary:present',
      'b/deep/four.jpg:primary:present',
      'b/three.png:primary:present',
      'top.jpg:primary:present'
    ])
    expect(file('a/one.jpg.xmp')!.photo_id).toBe(photoIdOf('a/one.jpg'))
    expect(photoCount()).toBe(5)
    expect(folder('a')).toEqual({ status: 'present', photo_count: 2 })
    expect(folder('b')).toEqual({ status: 'present', photo_count: 1 })
    expect(rootStatus()).toBe('online')
    one = photoIdOf('a/one.jpg')
    two = photoIdOf('a/two.jpg')
    four = photoIdOf('b/deep/four.jpg')
    core.sql.q(`UPDATE photos SET rating = 4, color_label = 'red', title = 'Keep me' WHERE id = ?`).run(one)
    core.sql.q(`UPDATE photos SET rating = 2 WHERE id = ?`).run(four)
  })

  it('an unchanged rescan is a no-op', async () => {
    const before = files()
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, updated: 0, moved: 0, missing: 0 })
    expect(files()).toEqual(before)
    expect(photoCount()).toBe(5)
  })

  it('modified content refreshes the file and derived state but keeps the photo and its user data', async () => {
    core.sql.q('UPDATE photos SET thumb_rev = 3 WHERE id = ?').run(one)
    const oldSize = file('a/one.jpg')!.size
    await image(join(lib, 'a/one.jpg'), 9)
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, updated: 1, moved: 0, missing: 0 })
    const row = file('a/one.jpg')!
    expect(row.photo_id).toBe(one)
    expect(row.size).not.toBe(oldSize)
    expect(row.size).toBe(statSync(join(lib, 'a/one.jpg')).size)
    expect(photo(one)).toMatchObject({ rating: 4, color_label: 'red', title: 'Keep me', thumb_rev: 0 })
    expect(photoCount()).toBe(5)
  })

  it('a rename within the folder relinks the same photo (no new photo, no missing row)', async () => {
    renameSync(join(lib, 'a/one.jpg'), join(lib, 'a/renamed.jpg'))
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, moved: 1, missing: 0 })
    expect(file('a/one.jpg')).toBeUndefined()
    expect(file('a/renamed.jpg')).toMatchObject({ photo_id: one, status: 'present', role: 'primary' })
    expect(photo(one)).toMatchObject({ rating: 4, title: 'Keep me' })
    expect(photoCount()).toBe(5)
  })

  it('moves into another folder and into a brand-new folder keep photo ids and user data', async () => {
    renameSync(join(lib, 'a/renamed.jpg'), join(lib, 'b/moved.jpg'))
    mkdirSync(join(lib, 'c/new'), { recursive: true })
    renameSync(join(lib, 'b/deep/four.jpg'), join(lib, 'c/new/four.jpg'))
    const stats = await scanRoot(rootId)
    expect(stats).toMatchObject({ added: 0, moved: 2, missing: 0 })
    expect(file('b/moved.jpg')).toMatchObject({ photo_id: one, status: 'present' })
    expect(file('c/new/four.jpg')).toMatchObject({ photo_id: four, status: 'present' })
    expect(photo(one)).toMatchObject({ rating: 4, color_label: 'red', title: 'Keep me' })
    expect(photo(four)).toMatchObject({ rating: 2 })
    expect(folder('a')!.photo_count).toBe(1)
    expect(folder('b')!.photo_count).toBe(2)
    expect(folder('b/deep')!.photo_count).toBe(0)
    expect(folder('c/new')).toEqual({ status: 'present', photo_count: 1 })
    expect(photoCount()).toBe(5)
  })

  it('a copy next to its still-present original is a new photo, not a move', async () => {
    copyFileSync(join(lib, 'b/three.png'), join(lib, 'b/three-copy.png'))
    expect(await scanRoot(rootId)).toMatchObject({ added: 1, moved: 0, missing: 0 })
    expect(photoIdOf('b/three-copy.png')).not.toBe(photoIdOf('b/three.png'))
    expect(photoCount()).toBe(6)
  })

  it('a deleted file is marked missing; the photo and its data stay in the catalog', async () => {
    core.sql.q('UPDATE photos SET rating = 5 WHERE id = ?').run(two)
    rmSync(join(lib, 'a/two.jpg'))
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, moved: 0, missing: 1 })
    const row = file('a/two.jpg')!
    expect(row).toMatchObject({ status: 'missing', photo_id: two })
    expect(row.missing_since).toBeGreaterThan(0)
    expect(photo(two)).toMatchObject({ rating: 5 })
    expect(folder('a')!.photo_count).toBe(0)
  })

  it('a whole folder tree removed from disk marks its folders and files missing', async () => {
    renameSync(join(lib, 'b'), join(tmp, 'b-away'))
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, moved: 0, missing: 3 })
    expect(folder('b')!.status).toBe('missing')
    expect(folder('b/deep')!.status).toBe('missing')
    for (const rel of ['b/moved.jpg', 'b/three.png', 'b/three-copy.png']) expect(file(rel)!.status).toBe('missing')
    expect(file('c/new/four.jpg')!.status).toBe('present')
    expect(photo(one)).toMatchObject({ rating: 4, title: 'Keep me' })
    expect(photoCount()).toBe(6)
  })

  it('the folder re-added brings the same photos back with their user data', async () => {
    renameSync(join(tmp, 'b-away'), join(lib, 'b'))
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, moved: 0, missing: 0 })
    expect(folder('b')).toEqual({ status: 'present', photo_count: 3 })
    expect(folder('b/deep')!.status).toBe('present')
    expect(file('b/moved.jpg')).toMatchObject({ status: 'present', photo_id: one, missing_since: null })
    expect(photo(one)).toMatchObject({ rating: 4, color_label: 'red', title: 'Keep me' })
    expect(photoCount()).toBe(6)
  })

  it('an unreachable root goes offline without marking anything missing, then comes back online', async () => {
    const before = files()
    renameSync(lib, `${lib}-unplugged`)
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, updated: 0, moved: 0, missing: 0, folders: 0 })
    expect(rootStatus()).toBe('offline')
    expect(files()).toEqual(before)
    renameSync(`${lib}-unplugged`, lib)
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, updated: 0, moved: 0, missing: 0 })
    expect(rootStatus()).toBe('online')
    expect(files()).toEqual(before)
  })

  it('never needed the media process for plain images without EXIF thumbnails or Live Photo pairs', () => {
    expect(mediaCalls).toEqual([])
  })
})
