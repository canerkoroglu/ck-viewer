import Database from 'better-sqlite3'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcPeer, type Endpoint, type HandlerCtx } from '@shared/rpc'
import type { PhotoDetailDTO, ProxyStatusDTO } from '@shared/types'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate, openThumbs } from '../src/core/db'
import { scanRoot } from '../src/core/scanner'
import { assetHandlers } from '../src/core/assets'
import { proxyStatus, type PlayableAsset } from '../src/core/assets/proxy'
import { handlers as photoHandlers } from '../src/core/features/photo'
import { orientBuffer, writeFull, type DecodeInput } from '../src/media/decode'
import { closeImageio, imageio, HelperError } from '../src/media/imageio'
import { sensorRawDecodeWorks } from './raw-probe'

/**
 * Core-side media compatibility with a real ck-imageio helper behind an in-memory Media peer:
 * Live Photo pairing in the scanner (ContentIdentifier + stem), ck://live, ck://media with an on-demand H.264 proxy
 * (+ progress events), ck://full for RAW at sensor resolution, PhotoDetailDTO fullRes/live/playable.
 */

const APP = resolve(__dirname, '..')
const BIN = join(APP, 'resources/bin/ck-imageio')
const FX = join(APP, '.cache/fixtures/media')
const ready = process.platform === 'darwin' && existsSync(BIN) && existsSync(join(FX, 'live'))
/** CIRAWFilter needs a GPU; virtualized CI runners only get the embedded preview. */
const sensorRaw = ready && sensorRawDecodeWorks(BIN, join(FX, 'raw/fuji-xt20.RAF'))

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

let lib = ''
let libRoot = 0
type ProxyEvent = { id: number; part: string; state: ProxyStatusDTO['state'] }
const events: ProxyEvent[] = []
const settled = new Map<number, (e: ProxyEvent) => void>()
/** Resolves on the proxy's terminal `media.proxy.progress` event (ready / failed). */
function proxySettled(id: number): Promise<ProxyEvent> {
  const { promise, resolve } = Promise.withResolvers<ProxyEvent>()
  settled.set(id, resolve)
  return promise
}

interface FileRow {
  name: string
  role: string
  status: string
  photo_id: number | null
  has_live: number | null
  media_type: string | null
}
const fileRows = () =>
  core.sql
    .q(`SELECT f.name, f.role, f.status, f.photo_id, p.has_live, p.media_type FROM files f LEFT JOIN photos p ON p.id = f.photo_id ORDER BY f.name`)
    .all() as FileRow[]
const byName = (name: string) => fileRows().find((r) => r.name === name)
const detail = (id: number) => photoHandlers['photo.detail']!({ id }, { signal: new AbortController().signal } as never) as PhotoDetailDTO

beforeAll(async () => {
  if (!ready) return
  process.env.CK_IMAGEIO = BIN
  const tmp = mkdtempSync(join(tmpdir(), 'ck-media-core-'))
  lib = join(tmp, 'lib')
  for (const d of ['live', 'video']) {
    mkdirSync(join(lib, d), { recursive: true })
    for (const n of readdirSync(join(FX, d))) copyFileSync(join(FX, d, n), join(lib, d, n))
  }
  core.env = { userData: tmp, resources: join(APP, 'resources'), catalogDir: tmp, cacheDir: join(tmp, 'cache'), modelsDir: tmp, logsDir: tmp, dev: false }
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db, loadMigrations())
  core.sql = new Sql(db)
  core.thumbs = openThumbs(core.env.cacheDir)

  // Media process stand-in: the same helper-backed functions media/index.ts exposes.
  const [coreEnd, mediaEnd] = pair()
  const h = imageio()!
  const media: RpcPeer = new RpcPeer(mediaEnd, {
    liveIds: async (p: { paths: string[] }) => (await h.liveIds(p.paths)).ids,
    orientJpegs: (p: { items: { jpeg: Uint8Array; orientation: number }[] }) =>
      Promise.all(p.items.map(async (it) => new Uint8Array(await orientBuffer(it.jpeg, it.orientation)))),
    probeVideo: async (p: { path: string }) => {
      try {
        return await h.video({ path: p.path })
      } catch (err) {
        if (err instanceof HelperError && err.code === 'unsupported') return null
        throw err
      }
    },
    transcode: (p: { path: string; out: string; key: string }, ctx: HandlerCtx) =>
      h.transcode({ path: p.path, out: p.out }, (progress) => media.emit('media.transcode.progress', { key: p.key, progress }), ctx.signal),
    full: (p: { input: DecodeInput; out: string }) => writeFull(p.input, p.out)
  })
  core.media.set(new RpcPeer(coreEnd, {}))
  const [rendA, rendB] = pair()
  core.renderers.add(new RpcPeer(rendA, {}))
  new RpcPeer(rendB, {}).on<ProxyEvent>('media.proxy.progress', (e) => {
    events.push(e)
    if (e.state === 'ready' || e.state === 'failed') settled.get(e.id)?.(e)
  })

  libRoot = Number(db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'lib', 0)`).run(lib).lastInsertRowid)
  await scanRoot(libRoot)
}, 120_000)

afterAll(() => closeImageio())

describe.skipIf(!ready)('Live Photos, playable video and full-resolution assets', () => {
  it('pairs a Live Photo (matching ContentIdentifier) into one photo and ignores .AAE', () => {
    const still = byName('IMG_0001.HEIC')!
    const motion = byName('IMG_0001.MOV')!
    expect(motion.role).toBe('sidecar_other')
    expect(motion.photo_id).toBe(still.photo_id)
    expect(still.has_live).toBe(1)
    expect(byName('IMG_0001.AAE')).toBeUndefined()
    const d = detail(still.photo_id!)
    expect(d.live).toBe(true)
    expect(d.fullRes).toBe('full')
    expect(d.mt).toBe('image')
  })

  it('keeps same-stem files with different ContentIdentifiers apart, pairs anonymous short clips by name', () => {
    expect(byName('IMG_0002.MOV')).toMatchObject({ role: 'primary', media_type: 'video' })
    expect(byName('IMG_0002.HEIC')!.has_live).toBe(0)
    expect(byName('pair.mov')).toMatchObject({ role: 'sidecar_other', photo_id: byName('pair.jpg')!.photo_id })
    const photos = (core.sql.q('SELECT count(*) AS n FROM photos').get() as { n: number }).n
    // live: IMG_0001, IMG_0002 (+ its video), pair; video: 3 clips.
    expect(photos).toBe(7)
  })

  it('streams the Live Photo motion part from ck://live', async () => {
    const id = byName('IMG_0001.HEIC')!.photo_id!
    const r = (await assetHandlers['asset.playable']({ id, part: 'live' })) as PlayableAsset
    expect('path' in r && r.path.endsWith('IMG_0001.MOV')).toBe(true)
    expect(await proxyStatus(id, 'live')).toMatchObject({ state: 'native' })
  })

  it('serves a playable H.264 original directly', async () => {
    const id = byName('clip-h264.mp4')!.photo_id!
    const r = (await assetHandlers['asset.playable']({ id, part: 'media' })) as PlayableAsset
    expect(r).toMatchObject({ mime: 'video/mp4' })
    expect(detail(id).playable).toBe('native')
  })

  it('makes an H.264 proxy on demand for ProRes, reporting progress, then serves it', async () => {
    const id = byName('clip-prores.mov')!.photo_id!
    expect(await proxyStatus(id)).toMatchObject({ state: 'idle' })
    expect(detail(id)).toMatchObject({ playable: 'proxy', fullRes: 'preview' })
    const done = proxySettled(id)
    const first = (await assetHandlers['asset.playable']({ id, part: 'media' })) as PlayableAsset
    expect('pending' in first && first.pending.state).toBe('transcoding')
    expect(await done).toMatchObject({ state: 'ready' })
    expect(await proxyStatus(id)).toMatchObject({ state: 'ready', progress: 1 })
    const served = (await assetHandlers['asset.playable']({ id, part: 'media' })) as PlayableAsset
    if (!('path' in served)) throw new Error('proxy not served')
    expect(served.mime).toBe('video/mp4')
    const v = await imageio()!.video({ path: served.path })
    expect(v).toMatchObject({ codec: 'avc1', playable: 'native' })
    expect(events.filter((e) => e.id === id).map((e) => e.state)).toEqual(expect.arrayContaining(['transcoding', 'ready']))
  }, 60_000)

  it('absorbs a motion file catalogued earlier as a separate video once its still appears', async () => {
    copyFileSync(join(FX, 'live/pair.mov'), join(lib, 'live/late.mov'))
    await scanRoot(libRoot)
    const before = byName('late.mov')!
    expect(before).toMatchObject({ role: 'primary', media_type: 'video' })
    copyFileSync(join(FX, 'live/pair.jpg'), join(lib, 'live/late.jpg'))
    await scanRoot(libRoot)
    const after = byName('late.mov')!
    expect(after.role).toBe('sidecar_other')
    expect(after.photo_id).toBe(byName('late.jpg')!.photo_id)
    expect(core.sql.q('SELECT 1 FROM photos WHERE id = ?').get(before.photo_id)).toBeUndefined()
  }, 60_000)

  it('drops the Live flag when the motion file disappears', async () => {
    rmSync(join(lib, 'live/IMG_0001.MOV'))
    await scanRoot(libRoot)
    expect(byName('IMG_0001.MOV')!.status).toBe('missing')
    expect(byName('IMG_0001.HEIC')!.has_live).toBe(0)
  }, 60_000)

  it.skipIf(!sensorRaw)(
    'ck://full renders RAW at sensor resolution and caches it',
    async () => {
      const root = Number(
        core.sql.db.prepare(`INSERT INTO roots(current_path, display_name, created_at) VALUES (?, 'raw', 0)`).run(join(FX, 'raw')).lastInsertRowid
      )
      await scanRoot(root)
      const id = byName('fuji-xt20.RAF')!.photo_id!
      const f = await assetHandlers['asset.full']({ id })
      expect(f.mime).toBe('image/jpeg')
      const m = await sharp(f.path).metadata()
      expect([m.width, m.height]).toEqual([6000, 4000])
      const t0 = Date.now()
      expect((await assetHandlers['asset.full']({ id })).path).toBe(f.path)
      expect(Date.now() - t0).toBeLessThan(200)
      const jpg = byName('pair.jpg')!.photo_id!
      expect((await assetHandlers['asset.full']({ id: jpg })).path.endsWith('pair.jpg')).toBe(true)
    },
    120_000
  )
})
