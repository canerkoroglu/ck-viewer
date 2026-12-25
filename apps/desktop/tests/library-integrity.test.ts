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
import { compileGlob } from '@shared/glob'
import { SETTINGS_SCHEMA } from '@shared/contract/settings'
import { pathFilter, watcherIgnoreGlobs } from '../src/core/scan/patterns'
import { mergeNestedRoot } from '../src/core/scan/merge'
import { confirmLocate, locateFile } from '../src/core/scan/relink'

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
const files = (): FileRow[] =>
  all<Omit<FileRow, 'path'> & { root: string; rel: string }>(
    `SELECT r.current_path AS root, CASE d.rel_path WHEN '' THEN f.name ELSE d.rel_path || '/' || f.name END AS rel, f.status, f.photo_id
     FROM files f JOIN folders d ON d.id = f.folder_id JOIN roots r ON r.id = d.root_id WHERE f.role = 'primary' ORDER BY root, rel`
  ).map(({ root, rel, ...f }) => ({ ...f, path: join(root, rel) }))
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

  it('the go-to bar finds a folder by its path, exact or in another case', async () => {
    const at = async (path: string) =>
      (await library['library.resolvePath']!({ path }, {} as never)) as { status: string; exact?: boolean; rest?: string; target?: { path: string } }
    expect(await at(join(lib(), 'trip/day1'))).toMatchObject({ status: 'inside', exact: true, target: { path: join(lib(), 'trip/day1') } })
    expect(await at(join(lib(), 'TRIP/new/deep'))).toMatchObject({ status: 'inside', exact: false, rest: 'new/deep', target: { path: join(lib(), 'trip') } })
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

  it('Locate File onto a path another catalog entry occupies keeps that entry’s albums and edits', async () => {
    const top = photoIdAt(join(lib(), 'top.jpg'))
    const copy = photoIdAt(join(lib(), 'later/top-1.jpg'))
    core.sql.q('UPDATE photos SET rating = 5 WHERE id = ?').run(copy)
    core.sql.q(`INSERT INTO albums(id, uuid, kind, name, created_at, updated_at) VALUES (900, 'al-900', 'album', 'Picks', 0, 0)`).run()
    core.sql.q('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (900, ?, 1, 0)').run(copy)
    const r = await locateFile(top, join(lib(), 'later/top-1.jpg'))
    expect(r).toMatchObject({ status: 'confirm', replaces: { photoId: copy } })
    if (r.status !== 'confirm') throw new Error('expected a confirmation for an occupied path')
    expect(await confirmLocate(r.confirm)).toEqual({ status: 'relinked' })
    expect(fileAt(join(lib(), 'later/top-1.jpg'))).toMatchObject({ status: 'present', photo_id: top })
    expect(all('SELECT id FROM photos WHERE id = ?', copy)).toEqual([])
    expect(rating(top)).toBe(5)
    expect(all<{ photo_id: number }>('SELECT photo_id FROM album_photos WHERE album_id = 900')).toEqual([{ photo_id: top }])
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

describe('nested-root merge of a file both roots catalogued', () => {
  let n = 0
  const run = (sql: string, ...params: unknown[]) => Number(core.sql.q(sql).run(...params).lastInsertRowid)
  const val = (sql: string, ...params: unknown[]) => core.sql.val<number | null>(sql, ...params) ?? null
  /** Child root `<base>/sub` and parent root `<base>`, each with its own photo for `<base>/sub/x.jpg`. */
  function twin(): { child: number; parent: number; childPhoto: number; parentPhoto: number } {
    const base = join(tmp, `twin-${++n}`)
    const child = newRoot(join(base, 'sub'))
    const parent = newRoot(base)
    const folder = (root: number, rel: string) => run(`INSERT INTO folders(root_id, rel_path, name) VALUES (?, ?, ?)`, root, rel, rel)
    const photo = (folderId: number) => {
      const id = run(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpeg', 0, 0)`, `twin-${n}-${folderId}`)
      run(
        `INSERT INTO files(folder_id, photo_id, role, name, name_fold, ext, size, mtime_ms, seen_scan_id) VALUES (?, ?, 'primary', 'x.jpg', 'x.jpg', 'jpg', 1, 1, 0)`,
        folderId,
        id
      )
      return id
    }
    const childPhoto = photo(folder(child, ''))
    folder(parent, '')
    const parentPhoto = photo(folder(parent, 'sub'))
    return { child, parent, childPhoto, parentPhoto }
  }
  const album = (name: string) => run(`INSERT INTO albums(uuid, kind, name, created_at, updated_at) VALUES (?, 'album', ?, 0, 0)`, `al-${name}`, name)
  const tag = (name: string) => run(`INSERT INTO tags(uuid, name, name_fold, path, created_at) VALUES (?, ?, ?, ?, 0)`, `tg-${name}`, name, name, name)
  const albumsOf = (id: number) => core.sql.col('SELECT album_id FROM album_photos WHERE photo_id = ? ORDER BY album_id', id)

  it('keeps the photo with more user data and folds the other one’s albums, faces, tags and fields into it', () => {
    const t = twin()
    // The child copy only has a rating (user_rev 1); the parent copy has albums, a named face, a tag, a custom label
    // and a stack opt-out, none of which bump user_rev.
    core.sql.q('UPDATE photos SET rating = 4, user_rev = 1 WHERE id = ?').run(t.childPhoto)
    const a1 = album('trip')
    const a2 = album('best')
    for (const a of [a1, a2]) run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', a, t.parentPhoto)
    const person = run(`INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES ('pp-ann', 'Ann', 'ann', 0, 0)`)
    const face = run(
      `INSERT INTO faces(photo_id, x, y, w, h, source, person_id, assignment, created_at, updated_at) VALUES (?, 0, 0, 1, 1, 'detector', ?, 'confirmed', 0, 0)`,
      t.parentPhoto,
      person
    )
    // Same face detected on the child copy, unnamed: one set survives, not both.
    run(`INSERT INTO faces(photo_id, x, y, w, h, source, created_at, updated_at) VALUES (?, 0, 0, 1, 1, 'detector', 0, 0)`, t.childPhoto)
    const tg = tag('beach')
    run(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', 0)`, t.parentPhoto, tg)
    const label = run(`INSERT INTO custom_labels(name) VALUES ('print')`)
    run('INSERT INTO photo_custom_labels(photo_id, label_id) VALUES (?, ?)', t.parentPhoto, label)
    run('INSERT INTO stack_optout(photo_id) VALUES (?)', t.parentPhoto)

    expect(mergeNestedRoot(t.child, t.parent, 'sub')).toEqual([t.childPhoto])
    const keep = t.parentPhoto
    expect(val('SELECT count(*) FROM photos WHERE id = ?', t.childPhoto)).toBe(0)
    expect(albumsOf(keep)).toEqual([a1, a2])
    expect(core.sql.col('SELECT id FROM faces WHERE photo_id = ?', keep)).toEqual([face])
    expect(val('SELECT person_id FROM photo_people WHERE photo_id = ?', keep)).toBe(person)
    expect(val('SELECT face_count FROM photos WHERE id = ?', keep)).toBe(1)
    expect(val('SELECT photo_count FROM tags WHERE id = ?', tg)).toBe(1)
    expect(val('SELECT count(*) FROM photo_custom_labels WHERE photo_id = ?', keep)).toBe(1)
    expect(val('SELECT count(*) FROM stack_optout WHERE photo_id = ?', keep)).toBe(1)
    // The child copy's rating is adopted and queued for the XMP sync.
    expect(rating(keep)).toBe(4)
    expect(val('SELECT user_rev FROM photos WHERE id = ?', keep)).toBe(2)
    expect(val(`SELECT count(*) FROM files WHERE photo_id = ?`, keep)).toBe(1)
    expect(val('SELECT count(*) FROM roots WHERE id = ?', t.child)).toBe(0)
  })

  it('on a tie keeps the nested root’s photo and re-points the other copy’s rows (shared ones once)', () => {
    const t = twin()
    const shared = album('shared')
    const own = album('own')
    run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', shared, t.childPhoto)
    run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', shared, t.parentPhoto)
    run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', own, t.parentPhoto)
    const tg = tag('sea')
    // Suggested on the kept copy, accepted by the user on the other: the accepted one survives.
    run(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'suggested', 'ai_local', 0)`, t.childPhoto, tg)
    run(`INSERT INTO photo_tags(photo_id, tag_id, status, source, created_at) VALUES (?, ?, 'accepted', 'user', 0)`, t.parentPhoto, tg)
    core.sql.q(`UPDATE photos SET title = 'Kept', rating = 2 WHERE id = ?`).run(t.childPhoto)
    core.sql.q(`UPDATE photos SET title = 'Other', color_label = 'red' WHERE id = ?`).run(t.parentPhoto)
    // Equal scores (5 each): child = 3 albums + rating + title, parent = 2 albums + user tag + title + label.
    run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', album('extra1'), t.childPhoto)
    run('INSERT INTO album_photos(album_id, photo_id, position, added_at) VALUES (?, ?, 0, 0)', album('extra2'), t.childPhoto)

    expect(mergeNestedRoot(t.child, t.parent, 'sub')).toEqual([t.parentPhoto])
    const keep = t.childPhoto
    expect(albumsOf(keep)).toHaveLength(4)
    expect(core.sql.q('SELECT status, source FROM photo_tags WHERE photo_id = ?').all(keep)).toEqual([{ status: 'accepted', source: 'user' }])
    expect(val('SELECT photo_count FROM tags WHERE id = ?', tg)).toBe(1)
    expect(core.sql.q('SELECT title, rating, color_label FROM photos WHERE id = ?').get(keep)).toEqual({ title: 'Kept', rating: 2, color_label: 'red' })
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
    expect(compileGlob('a/**/b').test('a/b')).toBe(true)
    expect(compileGlob('a/**/b').test('a/x/y/b')).toBe(true)
    expect(compileGlob('a/*/b').test('a/x/y/b')).toBe(false)
  })

  it('classes, nested alternatives, ? and ** keep their meaning', () => {
    expect(compileGlob('IMG_[0-9][0-9].jpg').test('img_42.JPG')).toBe(true)
    expect(compileGlob('IMG_[0-9].jpg').test('IMG_a.jpg')).toBe(false)
    expect(compileGlob('[!.]*').test('.hidden')).toBe(false)
    expect(compileGlob('[!.]*').test('shown')).toBe(true)
    expect(compileGlob('[a-z]').test('/')).toBe(false)
    expect(compileGlob('{raw/{cr3,nef},jpg}/*').test('raw/NEF/x')).toBe(true)
    expect(compileGlob('{raw/{cr3,nef},jpg}/*').test('raw/x')).toBe(false)
    expect(compileGlob('a?c').test('a/c')).toBe(false)
    expect(compileGlob('a**c').test('a/b/c')).toBe(true)
    expect(compileGlob('**/x').test('x')).toBe(true)
    expect(compileGlob('[unclosed').test('[unclosed')).toBe(true)
  })

  it('a leading / or ./ anchors the pattern to the library folder', () => {
    for (const p of ['/Archive', './Archive', '/Archive/']) {
      const f = pathFilter([p], [])
      expect(f.walkDir('Archive'), p).toBe(false)
      expect(f.walkDir('2020/Archive'), p).toBe(true)
    }
    expect(pathFilter(['Archive'], []).walkDir('2020/Archive')).toBe(false)
    // Anchored patterns are path patterns: never handed to the native watcher as "this name anywhere".
    expect(watcherIgnoreGlobs(['/Archive', 'node_modules'])).toEqual(['**/node_modules', '**/node_modules/**'])
  })

  it('an invalid pattern is rejected by the settings schema and skipped by the scanner', () => {
    const schema = SETTINGS_SCHEMA['library.exclude']
    expect(schema.safeParse(['[z-a]']).success).toBe(false)
    expect(schema.safeParse(['{a,b']).success).toBe(false)
    expect(schema.safeParse([Array.from({ length: 7 }, () => '{a,b}').join('')]).success).toBe(false)
    expect(schema.safeParse(['[a-z]', '{a,b}', '# comment']).success).toBe(true)
    expect(SETTINGS_SCHEMA['library.include'].safeParse(['*.[z-a]']).success).toBe(false)
    // Catalog values that predate the check: the bad pattern is ignored, the others still apply.
    const f = pathFilter(['[z-a]', 'skip'], ['{x,y'])
    expect(f.walkDir('skip')).toBe(false)
    expect(f.walkDir('keep')).toBe(true)
    expect(f.takeFile('keep/a.jpg', false)).toBe(true)
    expect(watcherIgnoreGlobs(['[z-a]', 'skip'])).toEqual(['**/skip', '**/skip/**'])
  })

  it('matching is linear: wildcard chains cannot backtrack', () => {
    const g = compileGlob('*a*a*a*a*a*a*a*a*a*a*a*b')
    const name = 'a'.repeat(5000)
    const t0 = performance.now()
    expect(g.test(name)).toBe(false)
    expect(compileGlob('**a**a**a**a**a**b').test(`${'a/'.repeat(2000)}c`)).toBe(false)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
