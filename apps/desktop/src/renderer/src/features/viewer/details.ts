import { useSyncExternalStore } from 'react'
import type { RowDetailDTO } from '@shared/contract'
import { onEvent, rpc } from '../../lib/rpc'

/**
 * Per-photo list-view columns (camera, exposure, folder, size) cached by photo id. Missing ids are batched
 * into one `query.rowDetails` call per frame; bounded so memory stays flat on 100k-photo libraries.
 */

const MAX = 6000

class DetailCache {
  private map = new Map<number, RowDetailDTO>()
  private pending = new Set<number>()
  private inflight = new Set<number>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private version = 0
  private subs = new Set<() => void>()
  private wired = false

  get(id: number): RowDetailDTO | undefined {
    return this.map.get(id)
  }

  want(ids: number[]): void {
    this.wire()
    for (const id of ids) if (!this.map.has(id) && !this.inflight.has(id)) this.pending.add(id)
    if (this.pending.size && !this.timer) this.timer = setTimeout(() => void this.flush(), 16)
  }

  private wire(): void {
    if (this.wired) return
    this.wired = true
    onEvent('photo.changed', ({ ids }) => {
      let hit = false
      for (const id of ids) hit = this.map.delete(id) || hit
      if (hit) this.bump()
    })
    onEvent('library.changed', () => {
      this.map.clear()
      this.bump()
    })
  }

  private async flush(): Promise<void> {
    this.timer = null
    const ids = [...this.pending].slice(0, 1000)
    for (const id of ids) {
      this.pending.delete(id)
      this.inflight.add(id)
    }
    if (this.pending.size) this.timer = setTimeout(() => void this.flush(), 16)
    try {
      const rows = await rpc('query.rowDetails', { ids })
      for (const r of rows) {
        this.map.delete(r.id)
        this.map.set(r.id, r)
      }
      while (this.map.size > MAX) this.map.delete(this.map.keys().next().value!)
      this.bump()
    } catch {
      /* transient (core restart); rows re-request on next render */
    } finally {
      for (const id of ids) this.inflight.delete(id)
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

export const rowDetails = new DetailCache()

export function useRowDetailsVersion(): number {
  return useSyncExternalStore(rowDetails.subscribe, rowDetails.getVersion)
}
