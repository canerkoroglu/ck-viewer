import type { PhotoDetailDTO } from '@shared/types'
import { onEvent, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { thumbUrl } from '../../lib/thumb'
import { tiles } from '../../lib/tiles'
import { fitUrl, hiResUrl } from './media'

/**
 * Viewer / Quick Look pre-loading: warm the photos the next steps will show at the source the viewer uses at fit
 * (original for native formats, ck://preview for RAW/HEIC…) plus their 640 px thumbnails; when zoomed in, also the
 * next photo's full-resolution source. Requests for photos the user has jumped away from are aborted.
 */

const DETAIL_CAP = 300
const details = new Map<number, Promise<PhotoDetailDTO | null>>()
let wired = false

/**
 * Photo details for pre-loading and the slideshow, cached (bounded) until the photo changes.
 * `null` = unreadable (deleted meanwhile): callers skip it.
 */
export function cachedDetail(id: number): Promise<PhotoDetailDTO | null> {
  if (!wired) {
    wired = true
    onEvent('photo.changed', ({ ids }) => ids.forEach((i) => details.delete(i)))
    onEvent('library.changed', () => details.clear())
  }
  let p = details.get(id)
  if (!p) {
    p = rpc('photo.detail', { id }).catch(logged('photo.detail', null))
    details.set(id, p)
    while (details.size > DETAIL_CAP) details.delete(details.keys().next().value!)
  }
  return p
}

/** Warm-up requests in flight or done, by URL, with the query index they serve. */
const warm = new Map<string, { img: HTMLImageElement; index: number }>()
let generation = 0

function request(url: string, index: number): void {
  const cur = warm.get(url)
  if (cur) {
    cur.index = index
    return
  }
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  warm.set(url, { img, index })
}

/**
 * Warm `targets` (query indices, nearest first) around `center`. `hiResFor` additionally warms that index's
 * full-resolution source. Entries more than three steps from the centre are cancelled.
 */
export function warmAround(center: number, targets: number[], hiResFor: number | null): void {
  const gen = ++generation
  const keep = new Set([center, ...targets])
  for (const [url, w] of warm)
    if (!keep.has(w.index)) {
      w.img.src = '' // aborts an in-flight decode/fetch; finished ones just drop out of the map
      warm.delete(url)
    }
  for (const i of targets) {
    const t = tiles.get(i)
    if (!t || t.off) continue
    request(thumbUrl(t.id, 640, t.tv), i)
    if (t.mt === 'video') continue
    void cachedDetail(t.id).then((d) => {
      if (!d || gen !== generation) return
      request(fitUrl(d), i)
      if (i === hiResFor) {
        const hi = hiResUrl(d)
        if (hi) request(hi, i)
      }
    })
  }
}
