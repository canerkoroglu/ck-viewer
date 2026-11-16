import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import type { RootDTO } from '@shared/types'
import { core } from '../src/core/ctx'
import { openCatalog, openThumbs } from '../src/core/db'
import { scanRoot, scanSettled } from '../src/core/scanner'
import { setSetting } from '../src/core/settings'
import { stopWatchers } from '../src/core/watcher'
import { handlers as library } from '../src/core/features/library'
import { listGroups } from '../src/core/dupes/actions'
import { globToRegExp, pathFilter } from '../src/core/scan/patterns'

/**
 * Library integrity against a real temporary catalog and folder tree: nested-root merge keeps photo ids and user
 * data (LIB-05), move detection onto already-missing files and across roots, exclude patterns (LIB-02), and hidden
 * photos kept out of duplicate groups (LIB-13).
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
  path: string
  status: string
  photo_id: number | null
}

const all = <T>(sql: string, ...params: unknown[]): T[] => core.sql.q(sql).all(...params) as T[]
const files = () =>
  all<FileRow>(
    `SELECT r.current_path || '/' || CASE d.rel_path WHEN '' THEN f.name ELSE d.rel_path || '/' || f.name END AS path, f.status, f.photo_id
     FROM files f JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id WHERE f.role = 'primary' ORDER BY path`
  )
const fileAt = (path: string) => files().find((f) => f.path === path)
const photoIdAt = (path: string): number => {
  const id = fileAt(path)?.photo_id
  if (id == null) throw new Error(`no photo at ${path}`)
  return id
}
const photoCount = () => all<{ n: number }>('SELECT count(*) AS n FROM photos')[0].n
const rating = (id: number) => all<{ rating: number }>('SELECT rating FROM photos WHERE id = ?', id)[0]?.rating
const newRoot = (path: string) => Number(core.sql.q(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'r', 0)`).run(path).lastInsertRowid)

async function image(path: string, seed: number): Promise<void> {
  const img = sharp({ create: { width: 30 + seed * 6, height: 20 + seed * 3, channels: 3, background: { r: (seed * 41) % 256, g: (seed * 89) % 256, b: 90 } } })
  writeFileSync(path, await img.jpeg({ quality: 80 }).toBuffer())
}

let tmp = ''
const tokens = new Map<string, string>()
let mainPeer: RpcPeer | null = null
let mediaPeer: RpcPeer | null = null

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-lib-int-'))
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
  const [coreMedia, mediaEnd] = pair()
  mediaPeer = new RpcPeer(mediaEnd, {
    orientJpegs: (p: { items: { jpeg: Uint8Array }[] }) => p.items.map((i) => i.jpeg),
    liveIds: (p: { paths: string[] }) => p.paths.map(() => null)
  })
  core.media.set(new RpcPeer(coreMedia, {}))
  const [coreMain, mainEnd] = pair()
  mainPeer = new RpcPeer(mainEnd, { 'main.resolvePathToken': ({ token }: { token: string }) => tokens.get(token) ?? null })
  core.main.set(new RpcPeer(coreMain, {}))
})

afterAll(async () => {
  await stopWatchers()
  core.media.clear()
  core.main.clear()
  mediaPeer?.failAll('UNAVAILABLE', 'test finished')
  mainPeer?.failAll('UNAVAILABLE', 'test finished')
  core.sql?.db.close()
  core.thumbs?.db.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

describe('library integrity (steps run in order)', () => {
  const lib = () => join(tmp, 'lib')
  let childId = 0
  let parentId = 0

  it('adding a parent folder keeps the nested root’s photo ids and ratings', async () => {
    mkdirSync(join(lib(), 'trip/day1'), { recursive: true })
    await image(join(lib(), 'top.jpg'), 1)
    await image(join(lib(), 'trip/a.jpg'), 2)
    await image(join(lib(), 'trip/day1/b.jpg'), 3)
    childId = newRoot(join(lib(), 'trip'))
    await scanRoot(childId)
    const a = photoIdAt(join(lib(), 'trip/a.jpg'))
    const b = photoIdAt(join(lib(), 'trip/day1/b.jpg'))
    core.sql.q('UPDATE photos SET rating = 4 WHERE id = ?').run(a)
    core.sql.q('UPDATE photos SET rating = 2 WHERE id = ?').run(b)

    tokens.set('parent-token-0001', lib())
    const root = await (library['library.addRoot'] as (p: { pathToken: string }) => Promise<RootDTO>)({ pathToken: 'parent-token-0001' })
    parentId = root.id
    await scanSettled(parentId)
    // Later steps scan explicitly; watcher-triggered rescans would race them (the subscription is set up by now).
    await stopWatchers()

    expect(photoIdAt(join(lib(), 'trip/a.jpg'))).toBe(a)
    expect(photoIdAt(join(lib(), 'trip/day1/b.jpg'))).toBe(b)
    expect(rating(a)).toBe(4)
    expect(rating(b)).toBe(2)
    expect(photoCount()).toBe(3)
    expect(files().every((f) => f.status === 'present')).toBe(true)
    expect(all<{ id: number }>('SELECT id FROM roots').map((r) => r.id)).toEqual([parentId])
    // The merged folders hang in the parent's tree.
    const tree = all<{ rel_path: string; parent: string | null }>(
      `SELECT d.rel_path, p.rel_path AS parent FROM folders d LEFT JOIN folders p ON p.id = d.parent_id WHERE d.root_id = ? ORDER BY d.rel_path`,
      parentId
    )
    expect(tree).toEqual([
      { rel_path: '', parent: null },
      { rel_path: 'trip', parent: '' },
      { rel_path: 'trip/day1', parent: 'trip' }
    ])
  })

  it('a file that reappears after it was already marked missing re-links onto the same photo', async () => {
    const b = photoIdAt(join(lib(), 'trip/day1/b.jpg'))
    renameSync(join(lib(), 'trip/day1/b.jpg'), join(tmp, 'b-away.jpg'))
    expect(await scanRoot(parentId)).toMatchObject({ missing: 1 })
    expect(fileAt(join(lib(), 'trip/day1/b.jpg'))?.status).toBe('missing')

    mkdirSync(join(lib(), 'later'))
    renameSync(join(tmp, 'b-away.jpg'), join(lib(), 'later/b-renamed.jpg'))
    expect(await scanRoot(parentId)).toMatchObject({ added: 0, moved: 1 })
    expect(fileAt(join(lib(), 'later/b-renamed.jpg'))).toMatchObject({ status: 'present', photo_id: b })
    expect(fileAt(join(lib(), 'trip/day1/b.jpg'))).toBeUndefined()
    expect(rating(b)).toBe(2)
    expect(photoCount()).toBe(3)
  })

  it('a file moved into another library folder keeps its photo (cross-root move)', async () => {
    const other = join(tmp, 'other')
    mkdirSync(other)
    const otherId = newRoot(other)
    await scanRoot(otherId)
    const a = photoIdAt(join(lib(), 'trip/a.jpg'))
    renameSync(join(lib(), 'trip/a.jpg'), join(other, 'a.jpg'))
    expect(await scanRoot(otherId)).toMatchObject({ added: 0, moved: 1 })
    expect(fileAt(join(other, 'a.jpg'))).toMatchObject({ status: 'present', photo_id: a })
    expect(rating(a)).toBe(4)
    expect(photoCount()).toBe(3)
  })

  it('identical copies stay new photos (ambiguous fingerprints are never re-linked)', async () => {
    const top = photoIdAt(join(lib(), 'top.jpg'))
    copyFileSync(join(lib(), 'top.jpg'), join(lib(), 'later/top-1.jpg'))
    copyFileSync(join(lib(), 'top.jpg'), join(lib(), 'later/top-2.jpg'))
    rmSync(join(lib(), 'top.jpg'))
    expect(await scanRoot(parentId)).toMatchObject({ added: 2, moved: 0, missing: 1 })
    expect(fileAt(join(lib(), 'top.jpg'))).toMatchObject({ status: 'missing', photo_id: top })
  })

  it('exclude patterns skip matching folders (by name and by path)', async () => {
    mkdirSync(join(lib(), 'Previews'))
    mkdirSync(join(lib(), 'archive/old'), { recursive: true })
    mkdirSync(join(lib(), 'archive/keep'), { recursive: true })
    await image(join(lib(), 'Previews/p.jpg'), 7)
    await image(join(lib(), 'archive/old/o.jpg'), 8)
    await image(join(lib(), 'archive/keep/k.jpg'), 9)
    await setSetting('library.exclude', ['.*', 'previews', 'archive/old'])
    await scanRoot(parentId)
    const paths = files().map((f) => f.path)
    expect(paths).toContain(join(lib(), 'archive/keep/k.jpg'))
    expect(paths).not.toContain(join(lib(), 'Previews/p.jpg'))
    expect(paths).not.toContain(join(lib(), 'archive/old/o.jpg'))
    const folders = all<{ rel_path: string }>('SELECT rel_path FROM folders WHERE root_id = ?', parentId).map((r) => r.rel_path)
    expect(folders).not.toContain('Previews')
    expect(folders).not.toContain('archive/old')
  })

  it('hidden photos are left out of duplicate group listings', () => {
    const ids = files()
      .filter((f) => f.status === 'present' && f.photo_id !== null)
      .map((f) => f.photo_id!)
    expect(ids.length).toBeGreaterThanOrEqual(4)
    const [p1, p2, p3, p4] = ids
    const group = (members: number[]) => {
      const g = Number(
        core.sql
          .q(`INSERT INTO duplicate_groups(kind, keeper_photo_id, member_count, total_bytes, created_at) VALUES ('exact', ?, ?, 0, 0)`)
          .run(members[0], members.length).lastInsertRowid
      )
      for (const m of members) core.sql.q('INSERT INTO duplicate_members(group_id, photo_id) VALUES (?, ?)').run(g, m)
      return g
    }
    const three = group([p1, p2, p3])
    group([p1, p4])
    core.sql.q('UPDATE photos SET hidden = 1 WHERE id IN (?, ?)').run(p2, p4)

    const res = listGroups({ offset: 0, limit: 50 })
    expect(res.total).toBe(1)
    expect(res.groups.map((g) => g.id)).toEqual([three])
    expect(res.groups[0].members.map((m) => m.id).sort((x, y) => x - y)).toEqual([p1, p3].sort((x, y) => x - y))
  })
})

describe('scan patterns', () => {
  it('match names anywhere, paths from the root, globstars and alternatives (case-insensitive)', () => {
    const f = pathFilter(['.*', '*.lrdata', 'Archive/2009', '**/Previews', 'tmp-{a,b}'], ['*.{jpg,cr3}'])
    expect(f.walkDir('Shoot.lrdata')).toBe(false)
    expect(f.walkDir('x/.git')).toBe(false)
    expect(f.walkDir('archive/2009')).toBe(false)
    expect(f.walkDir('Other/Archive/2009')).toBe(true)
    expect(f.walkDir('a/b/previews')).toBe(false)
    expect(f.walkDir('tmp-b')).toBe(false)
    expect(f.walkDir('tmp-c')).toBe(true)
    expect(f.takeFile('a/IMG_1.JPG', false)).toBe(true)
    expect(f.takeFile('a/IMG_1.png', false)).toBe(false)
    expect(f.takeFile('a/IMG_1.png.xmp', true)).toBe(true)
    expect(f.takeFile('a/.IMG_1.jpg', false)).toBe(false)
    expect(globToRegExp('a/**/b').test('a/b')).toBe(true)
    expect(globToRegExp('a/**/b').test('a/x/y/b')).toBe(true)
    expect(globToRegExp('a/*/b').test('a/x/y/b')).toBe(false)
  })
})
