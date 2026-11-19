import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { openCatalog, openThumbs } from '../src/core/db'
import { scanRoot, scanSettled } from '../src/core/scanner'
import { checkRoots, holdRoots, stopWatchers, unwatchRoot, watchRoot } from '../src/core/watcher'

/**
 * Root watcher and scan-queue races (LIB-04/LIB-05): concurrent subscriptions, subscriptions resolving after the root
 * changed, the 30 s root check against roots held by library operations or relocated mid-check, and scanSettled
 * covering queued folder scans. @parcel/watcher is replaced by a counting fake.
 */

const fake = vi.hoisted(() => ({ next: 0, live: new Map<number, string>(), gate: null as Promise<void> | null }))

vi.mock('@parcel/watcher', () => ({
  default: {
    subscribe: async (path: string) => {
      const n = ++fake.next
      if (fake.gate) await fake.gate
      fake.live.set(n, path)
      return { unsubscribe: async () => void fake.live.delete(n) }
    }
  }
}))

function pair(): [Endpoint, Endpoint] {
  let a: ((m: unknown) => void) | null = null
  let b: ((m: unknown) => void) | null = null
  return [
    { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
    { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
  ]
}

let tmp = ''
let dirs = 0
let mediaPeer: RpcPeer | null = null
const liveFor = (path: string) => [...fake.live.values()].filter((p) => p === path).length
const status = (id: number) => core.sql.val<string>('SELECT status FROM roots WHERE id = ?', id)

function root(opts: { exists?: boolean } = {}): { id: number; path: string } {
  const path = join(tmp, `root-${++dirs}`)
  if (opts.exists !== false) mkdirSync(path)
  const id = Number(core.sql.q(`INSERT INTO roots(current_path, display_name, status, created_at) VALUES (?, 'r', 'online', 0)`).run(path).lastInsertRowid)
  return { id, path }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-watch-race-'))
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
})

afterEach(async () => {
  fake.gate = null
  await stopWatchers()
  // Roots left over from a test must not take part in the next one's root check.
  core.sql.q('DELETE FROM roots').run()
})

afterAll(async () => {
  await stopWatchers()
  core.media.clear()
  mediaPeer?.failAll('UNAVAILABLE', 'test finished')
  core.sql?.db.close()
  core.thumbs?.db.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
})

describe('root watchers', () => {
  it('concurrent watchRoot calls leave exactly one subscription', async () => {
    const r = root()
    await Promise.all([watchRoot(r.id, r.path), watchRoot(r.id, r.path), watchRoot(r.id, r.path)])
    expect(liveFor(r.path)).toBe(1)
    await unwatchRoot(r.id)
    expect(liveFor(r.path)).toBe(0)
  })

  it('a subscription resolving after the root was removed or unwatched is dropped', async () => {
    const removed = root()
    const unwatched = root()
    const gate = Promise.withResolvers<void>()
    fake.gate = gate.promise
    const pending = [watchRoot(removed.id, removed.path), watchRoot(unwatched.id, unwatched.path)]
    core.sql.q('DELETE FROM roots WHERE id = ?').run(removed.id)
    core.sql.q('UPDATE roots SET watch = 0 WHERE id = ?').run(unwatched.id)
    gate.resolve()
    await Promise.all(pending)
    expect(liveFor(removed.path)).toBe(0)
    expect(liveFor(unwatched.path)).toBe(0)
  })

  it('unwatchRoot during a pending subscribe wins', async () => {
    const r = root()
    const gate = Promise.withResolvers<void>()
    fake.gate = gate.promise
    const pending = watchRoot(r.id, r.path)
    await unwatchRoot(r.id)
    gate.resolve()
    await pending
    expect(liveFor(r.path)).toBe(0)
  })
})

describe('root check', () => {
  it('leaves held roots alone, then re-subscribes them once released', async () => {
    const r = root()
    const release = holdRoots([r.id])
    await checkRoots()
    expect(liveFor(r.path)).toBe(0)
    release()
    await checkRoots()
    expect(liveFor(r.path)).toBe(1)
  })

  it('does not act on a root relocated while its old path was being probed', async () => {
    const r = root({ exists: false })
    const moved = join(tmp, `moved-${dirs}`)
    mkdirSync(moved)
    const check = checkRoots()
    // library.relocateRoot finishing while the check awaits the stat of the old (unreachable) path.
    core.sql.q('UPDATE roots SET current_path = ? WHERE id = ?').run(moved, r.id)
    await check
    expect(status(r.id)).toBe('online')
  })
})

describe('scan queue', () => {
  it('scanSettled waits for folder scans queued behind the running scan', async () => {
    const r = root()
    mkdirSync(join(r.path, 'sub'))
    writeFileSync(
      join(r.path, 'sub/a.jpg'),
      await sharp({ create: { width: 16, height: 16, channels: 3, background: '#468' } })
        .jpeg()
        .toBuffer()
    )
    const full = scanRoot(r.id)
    let queuedDone = false
    const queued = scanRoot(r.id, { folders: ['sub'] }).then(() => {
      queuedDone = true
    })
    await scanSettled(r.id)
    expect(queuedDone).toBe(true)
    await Promise.all([full, queued])
  })
})
