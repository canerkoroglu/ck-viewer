import { useSyncExternalStore } from 'react'
import type { TileDTO } from '@shared/types'
import { rpc } from './rpc'
import { TileCache } from './tile-cache'

/** Tiles of the open query. */
export const tiles = new TileCache((queryId, start, count) => rpc('query.window', { queryId, start, count }))

/** Renders on every change of the cache; for one tile use `useTile`. */
export function useTilesVersion(): number {
  return useSyncExternalStore(tiles.subscribe, tiles.getVersion)
}

/** The tile at a query index (undefined until its window is loaded); renders only when that tile changes. */
export function useTile(index: number): TileDTO | undefined {
  return useSyncExternalStore(tiles.subscribe, () => tiles.get(index))
}
