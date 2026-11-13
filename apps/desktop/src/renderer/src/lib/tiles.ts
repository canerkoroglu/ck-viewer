import { useSyncExternalStore } from 'react'
import type { TileDTO } from '@shared/types'
import { rpc } from './rpc'

/**
 * Tile window cache for the active query (SYSTEM_ARCHITECTURE §4.2): windows of 200 tiles,
 * bounded LRU so renderer memory is independent of library size.
 */

const WINDOW = 200
const MAX_WINDOWS = 24

class TileCache {
  private queryId: string | null = null
  private windows = new Map<number, TileDTO[]>()
  private loading = new Set<number>()
  private version = 0
  private subs = new Set<() => void>()
  private idToIndex = new Map<number, number>()

  reset(queryId: string | null): void {
    this.queryId = queryId
    this.windows.clear()
    this.loading.clear()
    this.idToIndex.clear()
    this.bump()
  }

  /** Keep cached windows but refetch them (after edits or new thumbnails). */
  refreshAll(): void {
    const keys = [...this.windows.keys()]
    for (const w of keys) void this.load(w, true)
  }

  refreshIds(ids: number[]): void {
    const wins = new Set<number>()
    for (const id of ids) {
      const i = this.idToIndex.get(id)
      if (i !== undefined) wins.add(Math.floor(i / WINDOW))
    }
    for (const w of wins) void this.load(w, true)
  }

  get(index: number): TileDTO | undefined {
    const w = this.windows.get(Math.floor(index / WINDOW))
    return w?.[index % WINDOW]
  }

  indexOf(id: number): number | undefined {
    return this.idToIndex.get(id)
  }

  ensure(start: number, end: number): void {
    if (!this.queryId) return
    for (let w = Math.floor(Math.max(0, start) / WINDOW); w <= Math.floor(Math.max(0, end) / WINDOW); w++) {
      if (!this.windows.has(w) && !this.loading.has(w)) void this.load(w)
    }
  }

  private async load(w: number, refresh = false): Promise<void> {
    const q = this.queryId
    if (!q || (this.loading.has(w) && !refresh)) return
    this.loading.add(w)
    try {
      const tiles = await rpc('query.window', { queryId: q, start: w * WINDOW, count: WINDOW })
      if (q !== this.queryId) return
      this.windows.delete(w)
      this.windows.set(w, tiles)
      tiles.forEach((t, i) => this.idToIndex.set(t.id, w * WINDOW + i))
      while (this.windows.size > MAX_WINDOWS) {
        const oldest = this.windows.keys().next().value!
        this.windows.get(oldest)?.forEach((t) => this.idToIndex.delete(t.id))
        this.windows.delete(oldest)
      }
      this.bump()
    } catch {
      /* query expired: the app re-opens it */
    } finally {
      this.loading.delete(w)
    }
  }

  private bump(): void {
    this.version++
    for (const s of this.subs) s()
  }

  subscribe = (cb: () => void): (() => void) => {
    this.subs.add(cb)
    return () => this.subs.delete(cb)
  }
  getVersion = (): number => this.version
}

export const tiles = new TileCache()

export function useTilesVersion(): number {
  return useSyncExternalStore(tiles.subscribe, tiles.getVersion)
}
