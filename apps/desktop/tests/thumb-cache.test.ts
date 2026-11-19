import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { core } from '../src/core/ctx'
import { openThumbs } from '../src/core/db'
import { touchThumbs, trimThumbs } from '../src/core/assets/cache'
import { thumb } from '../src/core/assets/images'
import type * as Settings from '../src/core/settings'

/** Thumbnail cache LRU: reads (main's ck://thumb batches and Core's own hits) keep `last_access` current for trimming. */

const ROW = 400
// 1000 bytes: room for two 400-byte thumbnails after trimming to 90%.
vi.mock('../src/core/settings', async (orig) => {
  const real = await orig<typeof Settings>()
  return { ...real, setting: (key: string) => (key === 'cache.thumbsGB' ? 1000 / 1024 ** 3 : real.setting(key as never)) }
})

let tmp: string
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ck-thumbs-'))
  core.thumbs = openThumbs(tmp)
})
afterAll(() => {
  core.thumbs.db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const HOUR = 3600_000
const put = (photoId: number, lastAccess: number) =>
  core.thumbs
    .q(`INSERT INTO thumbnails(photo_id, tier, version, mime, width, height, data, last_access) VALUES (?, 160, 1, 'image/jpeg', 1, 1, ?, ?)`)
    .run(photoId, Buffer.alloc(ROW), lastAccess)
const stamp = (photoId: number) => core.thumbs.val<number>('SELECT last_access FROM thumbnails WHERE photo_id = ? AND tier = 160', photoId)

describe('thumbnail cache trimming', () => {
  it('evicts the least recently read thumbnails, not the oldest created', async () => {
    const now = Date.now()
    put(1, now - 4 * HOUR) // created first, but main keeps serving it
    put(2, now - 3 * HOUR) // created second, read through Core's fallback
    put(3, now - 2 * HOUR)
    put(4, now - 1 * HOUR)

    touchThumbs([1, 160]) // batch main sends for what ck://thumb served
    expect((await thumb({ id: 2, tier: 160 })).data).toHaveLength(ROW)
    expect(stamp(1)).toBeGreaterThanOrEqual(now)
    expect(stamp(2)).toBeGreaterThanOrEqual(now)

    expect(trimThumbs()).toBe(2 * ROW)
    expect(core.thumbs.col('SELECT photo_id FROM thumbnails ORDER BY photo_id')).toEqual([1, 2])
  })

  it('writes nothing for a thumbnail stamped within the last few minutes', () => {
    const recent = Date.now() - 60_000
    put(5, recent)
    touchThumbs([5, 160, 5, 160])
    expect(stamp(5)).toBe(recent)
  })
})
