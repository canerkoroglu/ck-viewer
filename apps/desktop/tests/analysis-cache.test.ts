import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { core as Core } from '../src/core/ctx'
import type * as Photos from '../src/core/photos'

/** The decoded images thumbnails, faces and embeddings share (core/photos.ts). */

const SIZE = 24
const img = (w: number) => ({ w, h: 1, data: new Uint8Array(3 * w) })
let photos: typeof Photos
let core: typeof Core
let decoded: number[]

beforeEach(async () => {
  vi.resetModules()
  photos = await import('../src/core/photos')
  core = (await import('../src/core/ctx')).core
  decoded = []
  // Every photo is present and online; the media process answers with a 1000-px wide image.
  const row = (id: number) => ({ photo_id: id, root_path: '/r', rel_path: '', name: `${id}.jpg`, ext: 'jpg', root_status: 'online', file_status: 'present' })
  core.sql = { get: (_: string, id: number) => row(id), val: () => undefined } as unknown as typeof core.sql
  core.media.call = (async (_: string, p: { input: { path: string } }) => {
    const id = Number(/(\d+)\.jpg$/.exec(p.input.path)![1])
    decoded.push(id)
    if (id === 666) throw new Error('broken file')
    return img(1000)
  }) as typeof core.media.call
})

describe('analysis images', () => {
  it('are taken from the thumbnail task while the AI tasks keep up, and not beyond that', async () => {
    for (let id = 1; id <= SIZE; id++) {
      expect(photos.wantsAnalysis()).toBe(true)
      photos.putAnalysis(id, img(id))
    }
    expect(photos.wantsAnalysis()).toBe(false)
    expect((await photos.getAnalysis(7)).w).toBe(7)
    expect(photos.wantsAnalysis()).toBe(true)
    expect(decoded).toEqual([])
    // Makes room by dropping the one that was used.
    photos.putAnalysis(100, img(100))
    expect(photos.analysisAtHand()).toHaveLength(SIZE)
    expect(photos.analysisAtHand()[0]).toBe(100)
    expect(photos.analysisAtHand()).not.toContain(7)
  })

  it('decoded on demand stay, also when the rest is still waiting to be used', async () => {
    for (let id = 1; id <= SIZE; id++) photos.putAnalysis(id, img(id))
    await photos.getAnalysis(50)
    await photos.getAnalysis(50)
    expect(decoded).toEqual([50])
  })

  it('from before a new rendering are not used', async () => {
    photos.putAnalysis(1, img(1))
    photos.dropAnalysis(1)
    expect((await photos.getAnalysis(1)).w).toBe(1000)
  })

  it('are decoded ahead once, and a failure waits for the photo that needs it', async () => {
    photos.prefetchAnalysis(undefined)
    photos.prefetchAnalysis(8)
    await photos.getAnalysis(8)
    expect(decoded).toEqual([8])
    photos.prefetchAnalysis(666)
    await new Promise((r) => setTimeout(r, 5))
    await expect(photos.getAnalysis(666)).rejects.toThrow('broken file')
  })
})
