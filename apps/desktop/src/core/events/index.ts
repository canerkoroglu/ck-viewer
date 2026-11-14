import { core } from '../ctx'
import { log } from '../../node/log'
import { invalidateHome, recomputeEvents, spanOf } from './store'

/**
 * When events are recomputed:
 * - incrementally (time window around the touched photos) shortly after imports, geocoding, location edits;
 * - fully on the idle tick when anything happened that a window pass cannot see (removals, hides, settings).
 */

let dirty = true
const touched = new Set<number>()
let timer: NodeJS.Timeout | undefined
const DEBOUNCE_MS = 3000

export function markEventsDirty(): void {
  dirty = true
}

function flush(): void {
  timer = undefined
  const ids = [...touched]
  touched.clear()
  const span = spanOf(ids)
  if (!span) return
  try {
    recomputeEvents(span)
  } catch (err) {
    log.error('incremental events recompute failed', err)
  }
}

/** Photos whose time/location/place may have changed. */
export function touchEvents(ids: number[]): void {
  if (!ids.length) return
  for (const id of ids) touched.add(id)
  dirty = true
  clearTimeout(timer)
  timer = setTimeout(flush, DEBOUNCE_MS)
  timer.unref?.()
}

function full(): void {
  dirty = false
  try {
    recomputeEvents()
  } catch (err) {
    dirty = true
    log.error('events recompute failed', err)
  }
}

export function initEventsAuto(): void {
  core.hooks.on('metadata.written', ({ photoId }) => touchEvents([photoId]))
  core.hooks.on('photos.removed', () => markEventsDirty())
  // Hidden state and ratings (cover choice) change through user edits.
  core.hooks.on('photos.userChanged', () => markEventsDirty())
  core.hooks.on('settings.changed', ({ key }) => {
    if (!key.startsWith('events.')) return
    invalidateHome()
    full()
  })
  core.hooks.on('idle.tick', () => {
    if (dirty && !touched.size) full()
  })
  // First pass soon after startup when the library has photos but no events yet.
  const t = setTimeout(() => {
    const ev = core.sql.q('SELECT count(*) AS n FROM events').get() as { n: number }
    const ph = core.sql.q('SELECT count(*) AS n FROM photos WHERE taken_local IS NOT NULL').get() as { n: number }
    if (!ev.n && ph.n) full()
  }, 15000)
  t.unref?.()
}
