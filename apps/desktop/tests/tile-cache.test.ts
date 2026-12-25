import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TileDTO } from '../src/shared/types'
import { TileCache } from '../src/renderer/src/lib/tile-cache'

/** The grid's window cache: what counts as a change, and refreshes that arrive while a window is loading. */

const fetchWindow = vi.fn<(queryId: string, start: number, count: number) => Promise<TileDTO[]>>()

const tile = (id: number, extra: Partial<TileDTO> = {}) => ({ id, name: `${id}.jpg`, tv: 1, rating: 0, cl: ['a'], ...extra }) as TileDTO
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

let cache: TileCache
let served: TileDTO[]
let renders: number

beforeEach(async () => {
  served = [tile(1), tile(2), tile(3)]
  fetchWindow.mockReset().mockImplementation(async () => structuredClone(served))
  cache = new TileCache(fetchWindow)
  cache.reset('q')
  cache.ensure(0, 2)
  await flush()
  renders = 0
  cache.subscribe(() => renders++)
})

describe('tile cache', () => {
  it('keeps the objects of unchanged tiles and stays silent when nothing changed', async () => {
    const before = [0, 1, 2].map((i) => cache.get(i))
    cache.refreshIds([2])
    await flush()
    expect(fetchWindow).toHaveBeenCalledTimes(2)
    expect([0, 1, 2].map((i) => cache.get(i))).toEqual(before)
    expect(cache.get(1)).toBe(before[1])
    expect(renders).toBe(0)
  })

  it('replaces only the tiles that changed', async () => {
    const [a, b, c] = [0, 1, 2].map((i) => cache.get(i))
    served = [tile(1), tile(2, { rating: 4 }), tile(3)]
    cache.refreshAll()
    await flush()
    expect(renders).toBe(1)
    expect(cache.get(0)).toBe(a)
    expect(cache.get(1)).not.toBe(b)
    expect(cache.get(1)?.rating).toBe(4)
    expect(cache.get(2)).toBe(c)
  })

  it('notices a shorter window', async () => {
    served = [tile(1), tile(2)]
    cache.refreshAll()
    await flush()
    expect(renders).toBe(1)
    expect(cache.get(2)).toBeUndefined()
  })

  it('answers refreshes during a request with one more request, so the last change is never missed', async () => {
    let answer: (t: TileDTO[]) => void = () => undefined
    fetchWindow.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    cache.refreshIds([1])
    for (let i = 0; i < 5; i++) cache.refreshIds([1])
    expect(fetchWindow).toHaveBeenCalledTimes(2)
    served = [tile(1, { tv: 2 }), tile(2), tile(3)]
    answer([tile(1), tile(2), tile(3)])
    await flush()
    expect(fetchWindow).toHaveBeenCalledTimes(3)
    expect(cache.get(0)?.tv).toBe(2)
  })

  it('ignores an answer for a query that was closed', async () => {
    let answer: (t: TileDTO[]) => void = () => undefined
    fetchWindow.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    cache.refreshAll()
    cache.reset('next')
    cache.ensure(0, 2)
    answer([tile(9)])
    await flush()
    expect(cache.get(0)?.id).toBe(1)
  })
})
