import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import type { OrganizeOptions } from '@shared/contract/fileops'
import { core } from '../src/core/ctx'
import { openCatalog, openThumbs } from '../src/core/db'
import { scanRoot } from '../src/core/scanner'
import { undo, redo } from '../src/core/undo'
import { listBatches, undoBatch } from '../src/core/fileops/batches'
import { applyOrganize, organizeIds, previewOrganize } from '../src/core/fileops/organize'

/**
 * Organize into Folders (LIB-09) end to end on a scanned temporary library: preview paths, conflicts, RAW+JPEG
 * partners, XMP and Live Photo companions, the move itself (rows kept in place), a rescan finding nothing new or
 * missing, Edit › Undo / Redo and undo from the history. Steps run in order.
 */

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

let tmp = ''
let lib = ''
let rootId = 0
let mediaPeer: RpcPeer | null = null

const all = <T>(sql: string, ...params: unknown[]): T[] => core.sql.q<T>(sql).all(...params)

interface FileRow {
  id: number
  rel: string
  role: string
  status: string
  photo_id: number | null
}
const files = () =>
  all<FileRow>(
    `SELECT f.id, CASE d.rel_path WHEN '' THEN f.name ELSE d.rel_path || '/' || f.name END AS rel, f.role, f.status, f.photo_id
     FROM files f JOIN folders d ON d.id = f.folder_id ORDER BY rel`
  )
const fileAt = (rel: string) => files().find((f) => f.rel === rel)
const photoOf = (rel: string): number => {
  const id = fileAt(rel)?.photo_id
  if (id == null) throw new Error(`no photo at ${rel}`)
  return id
}
/** Every file under the library on disk (relative, sorted), hidden files excluded. */
function onDisk(dir = lib, prefix = ''): string[] {
  const out: string[] = []
  for (const n of readdirSync(dir)) {
    if (n.startsWith('.')) continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) out.push(...onDisk(p, `${prefix}${n}/`))
    else out.push(`${prefix}${n}`)
  }
  return out.sort()
}
const folderRels = () => all<{ rel_path: string }>('SELECT rel_path FROM folders WHERE root_id = ? ORDER BY rel_path', rootId).map((r) => r.rel_path)

async function image(path: string, seed: number, format: 'jpeg' | 'png' = 'jpeg'): Promise<void> {
  const img = sharp({ create: { width: 40 + seed * 8, height: 30 + seed * 4, channels: 3, background: { r: (seed * 53) % 256, g: 90, b: 128 } } })
  writeFileSync(path, await (format === 'png' ? img.png() : img.jpeg({ quality: 80 })).toBuffer())
}

const options = (o: Partial<OrganizeOptions> = {}): OrganizeOptions => ({
  rootId,
  template: '{date:YYYY}/{date:YYYY-MM-DD}',
  rename: null,
  onConflict: 'suffix',
  removeEmpty: true,
  ...o
})

const ids: Record<string, number> = {}
let selection: number[] = []
let fileIds: number[] = []

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-organize-'))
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
  const [coreEnd, mediaEnd] = pair()
  mediaPeer = new RpcPeer(mediaEnd, {
    orientJpegs: (p: { items: { jpeg: Uint8Array }[] }) => p.items.map((i) => i.jpeg),
    liveIds: (p: { paths: string[] }) => p.paths.map(() => null)
  })
  core.media.set(new RpcPeer(coreEnd, {}))

  mkdirSync(join(lib, 'trip', 'sub'), { recursive: true })
  mkdirSync(join(lib, 'nodate'))
  mkdirSync(join(lib, '2025', '2025-05-02'), { recursive: true })
  // RAW+JPEG stand-in: two primaries sharing a stem; the XMP belongs to the JPEG.
  await image(join(lib, 'trip', 'IMG_1.jpg'), 1)
  await image(join(lib, 'trip', 'IMG_1.png'), 2, 'png')
  writeFileSync(join(lib, 'trip', 'IMG_1.jpg.xmp'), '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
  // Live Photo: a short clip next to its still.
  await image(join(lib, 'trip', 'IMG_2.jpg'), 3)
  writeFileSync(join(lib, 'trip', 'IMG_2.mov'), 'motion')
  await image(join(lib, 'trip', 'sub', 'IMG_3.jpg'), 4)
  await image(join(lib, 'nodate', 'IMG_4.jpg'), 5)
  // Already in the target folder under IMG_2's name.
  await image(join(lib, '2025', '2025-05-02', 'IMG_2.jpg'), 6)
  rootId = Number(core.sql.q(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', 0)`).run(lib).lastInsertRowid)
  await scanRoot(rootId)

  ids.one = photoOf('trip/IMG_1.jpg')
  ids.onePng = photoOf('trip/IMG_1.png')
  ids.two = photoOf('trip/IMG_2.jpg')
  ids.three = photoOf('trip/sub/IMG_3.jpg')
  ids.four = photoOf('nodate/IMG_4.jpg')
  const taken = core.sql.q('UPDATE photos SET taken_local = ?, rating = ?, title = ? WHERE id = ?')
  taken.run(Date.UTC(2025, 4, 1, 10), 5, 'Harbour', ids.one)
  taken.run(Date.UTC(2025, 4, 1, 10), 5, 'Harbour RAW', ids.onePng)
  taken.run(Date.UTC(2025, 4, 2, 9), 3, 'Live', ids.two)
  taken.run(Date.UTC(2025, 4, 2, 18), 2, null, ids.three)
  taken.run(null, 1, null, ids.four)
  selection = [ids.one, ids.two, ids.three, ids.four]
  fileIds = files().map((f) => f.id)
})

afterAll(() => {
  core.media.clear()
  mediaPeer?.failAll('UNAVAILABLE', 'test finished')
  core.sql?.db.close()
  core.thumbs?.db.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

describe('organize into folders on a scanned library (steps run in order)', () => {
  it('scanned the fixture with the companions attached', () => {
    expect(fileAt('trip/IMG_1.jpg.xmp')).toMatchObject({ role: 'sidecar_xmp', photo_id: ids.one })
    expect(fileAt('trip/IMG_2.mov')).toMatchObject({ role: 'sidecar_other', photo_id: ids.two })
  })

  it('previews target paths with partners, sidecars, conflicts and undated photos', () => {
    const p = previewOrganize(selection, options())
    expect(p.error).toBeUndefined()
    expect(p.items.map((i) => [i.from, i.to, i.status, i.sidecars, i.companion])).toEqual([
      ['trip/IMG_1.jpg', '2025/2025-05-01/IMG_1.jpg', 'move', 1, false],
      ['trip/IMG_1.png', '2025/2025-05-01/IMG_1.png', 'move', 0, true],
      ['trip/IMG_2.jpg', '2025/2025-05-02/IMG_2-2.jpg', 'resolved', 1, false],
      ['trip/sub/IMG_3.jpg', '2025/2025-05-02/IMG_3.jpg', 'move', 0, false],
      ['nodate/IMG_4.jpg', 'nodate/IMG_4.jpg', 'skipped', 0, false]
    ])
    expect(p.items[4].reason).toBe('No capture date')
    expect(p).toMatchObject({ total: 5, move: 3, resolved: 1, skipped: 1, blocked: 0, companions: 1, files: 6, newFolders: 1, rootName: 'lib' })
    expect(p.sourceRoots).toEqual([rootId])

    const skip = previewOrganize(selection, options({ onConflict: 'skip' }))
    expect(skip.items.find((i) => i.photoId === ids.two)).toMatchObject({ status: 'skipped', reason: 'IMG_2.jpg already exists' })
    // Slashes inside a date format nest folders too; a rename template renames pairs alike.
    const renamed = previewOrganize([ids.one], options({ template: '{date:YYYY/MM}', rename: '{date:YYYYMMDD}_{seq:2}' }))
    expect(renamed.items.map((i) => i.to)).toEqual(['2025/05/20250501_01.jpg', '2025/05/20250501_01.png'])
    expect(previewOrganize(selection, options({ template: '{bogus}' })).error).toMatch(/Unknown token/)
    expect(previewOrganize(selection, options({ rootId: 9999 })).error).toBe('Choose a library folder to organize into')
  })

  it('a folder scope covers its sub-folders', () => {
    const trip = core.sql.val<number>('SELECT id FROM folders WHERE root_id = ? AND rel_path = ?', rootId, 'trip')!
    expect(organizeIds({ kind: 'folder', folderId: trip }).sort()).toEqual([ids.one, ids.onePng, ids.two, ids.three].sort())
    expect(organizeIds({ kind: 'root', rootId }).length).toBe(6)
  })

  it('moves photos with their companions, keeping every row, id and user data', async () => {
    const r = await applyOrganize(selection, options())
    expect(r).toMatchObject({ done: 6, failed: 0, skipped: 1, state: 'applied', cancelled: false })
    expect(onDisk()).toEqual([
      '2025/2025-05-01/IMG_1.jpg',
      '2025/2025-05-01/IMG_1.jpg.xmp',
      '2025/2025-05-01/IMG_1.png',
      '2025/2025-05-02/IMG_2-2.jpg',
      '2025/2025-05-02/IMG_2-2.mov',
      '2025/2025-05-02/IMG_2.jpg',
      '2025/2025-05-02/IMG_3.jpg',
      'nodate/IMG_4.jpg'
    ])
    // Emptied source folders are gone, on disk and in the catalog.
    expect(existsSync(join(lib, 'trip'))).toBe(false)
    expect(folderRels()).toEqual(['', '2025', '2025/2025-05-01', '2025/2025-05-02', 'nodate'])
    expect(
      files()
        .map((f) => f.id)
        .sort()
    ).toEqual([...fileIds].sort())
    expect(fileAt('2025/2025-05-01/IMG_1.jpg')).toMatchObject({ photo_id: ids.one, status: 'present' })
    expect(fileAt('2025/2025-05-01/IMG_1.jpg.xmp')).toMatchObject({ photo_id: ids.one, role: 'sidecar_xmp' })
    expect(fileAt('2025/2025-05-02/IMG_2-2.mov')).toMatchObject({ photo_id: ids.two, role: 'sidecar_other' })
    expect(all('SELECT id, rating, title, has_live FROM photos WHERE id IN (?, ?)', ids.one, ids.two)).toEqual([
      { id: ids.one, rating: 5, title: 'Harbour', has_live: 0 },
      { id: ids.two, rating: 3, title: 'Live', has_live: 1 }
    ])
    expect(core.sql.val('SELECT photo_count FROM folders WHERE rel_path = ?', '2025/2025-05-02')).toBe(3)
    const [b] = listBatches()
    expect(b).toMatchObject({ op: 'move', label: 'Organize 4 photos into folders', state: 'applied', canUndo: true, applied: 6 })
    expect(b.samples[0]).toEqual({ from: 'trip/IMG_1.jpg', to: '2025/2025-05-01/IMG_1.jpg' })
  })

  it('a rescan (what the watcher triggers) sees the moves as nothing new and nothing missing', async () => {
    const photos = core.sql.val('SELECT count(*) FROM photos')
    const stats = await scanRoot(rootId)
    expect(stats).toMatchObject({ added: 0, moved: 0, missing: 0 })
    expect(core.sql.val('SELECT count(*) FROM photos')).toBe(photos)
    expect(files().every((f) => f.status === 'present')).toBe(true)
    expect(previewOrganize(selection, options())).toMatchObject({ unchanged: 4, skipped: 1, move: 0 })
  })

  it('Edit › Undo puts everything back and removes the created folders; Redo moves again', async () => {
    expect(await undo()).toEqual({ label: 'Organize 4 photos into folders' })
    expect(onDisk()).toEqual([
      '2025/2025-05-02/IMG_2.jpg',
      'nodate/IMG_4.jpg',
      'trip/IMG_1.jpg',
      'trip/IMG_1.jpg.xmp',
      'trip/IMG_1.png',
      'trip/IMG_2.jpg',
      'trip/IMG_2.mov',
      'trip/sub/IMG_3.jpg'
    ])
    // 2025/2025-05-02 existed before (it holds another photo); 2025/2025-05-01 was created by the move.
    expect(folderRels()).toEqual(['', '2025', '2025/2025-05-02', 'nodate', 'trip', 'trip/sub'])
    expect(fileAt('trip/IMG_2.mov')).toMatchObject({ photo_id: ids.two, role: 'sidecar_other' })
    expect(
      files()
        .map((f) => f.id)
        .sort()
    ).toEqual([...fileIds].sort())
    expect(listBatches()[0]).toMatchObject({ state: 'undone', canUndo: false })
    expect(await scanRoot(rootId)).toMatchObject({ added: 0, moved: 0, missing: 0 })

    expect(await redo()).toEqual({ label: 'Organize 4 photos into folders' })
    expect(fileAt('2025/2025-05-02/IMG_3.jpg')?.photo_id).toBe(ids.three)
    expect(existsSync(join(lib, 'trip'))).toBe(false)

    // The redo is a new batch, undoable from the history (Settings › Backups & File Operations).
    const [redone] = listBatches()
    expect(redone).toMatchObject({ op: 'move', state: 'applied', canUndo: true })
    expect(await undoBatch(redone.id)).toMatchObject({ done: 6, failed: 0, state: 'undone' })
    expect(fileAt('trip/sub/IMG_3.jpg')?.photo_id).toBe(ids.three)
    expect(existsSync(join(lib, '2025', '2025-05-01'))).toBe(false)
  })
})
