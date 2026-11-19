import { locate } from './photos'
import { dragCopies, paths, trashed, trashPath } from './assets/files'
import { face, full, original, preview, region, thumb } from './assets/images'
import { playableAsset } from './assets/proxy'
import { touchThumbs } from './assets/cache'

/**
 * Asset lookups for main's `ck://` protocol handler. Main only ever sees numeric ids from the renderer;
 * paths are resolved here and only for catalogued photos in online roots.
 */

export { proxyStatus, type PlayableAsset } from './assets/proxy'

export const assetHandlers = {
  'asset.thumb': thumb,
  'asset.original': original,
  'asset.preview': preview,
  'asset.face': face,
  'asset.region': region,
  'asset.paths': paths,
  'asset.trashed': trashed,
  'asset.trashPath': trashPath,
  'asset.dragCopies': dragCopies,
  'asset.exists': ({ id }: { id: number }): boolean => !!locate(id),
  'asset.full': full,
  'asset.playable': playableAsset,
  /** Thumbnails main served itself, as flat [photoId, tier, …] (batched): their LRU stamp. */
  'asset.thumbsRead': ({ seen }: { seen: number[] }) => touchThumbs(seen)
}
