import { core } from '../ctx'
import { notifyChanged } from '../tasks/media-tasks'

/** Coalesced change notifications for the people UI (≤ ~2 per second during indexing). */

let timer: NodeJS.Timeout | null = null
let structural = false

export function announce(photoIds: number[] = [], invalidate = false): void {
  if (photoIds.length) notifyChanged(photoIds)
  structural ||= invalidate
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    core.emit('people.changed', {})
    if (structural) core.emit('query.invalidated', { reason: 'people' })
    structural = false
  }, 500)
}
