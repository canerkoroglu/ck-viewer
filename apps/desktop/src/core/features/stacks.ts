import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type { StacksSummaryDTO } from '@shared/contract/stacks'
import { core } from '../ctx'
import { isCollapsed, resolveSelection, recollapse, stacksInQuery } from '../query'
import {
  createManual,
  expandedStacks,
  partners,
  removeFromStack,
  repairStacks,
  setCover,
  stackDto,
  stackForPhoto,
  stacksChanged,
  summaryCounts,
  unstack
} from '../stacks/store'
import { passIfChanged, passNow, passState, recordBurstTags, requestPass } from '../stacks/scan'
import { burstScope, pickBestPreview, pickBestShots } from '../stacks/best-store'

/** Stacks — feature module: RAW+JPEG pairs, bursts, manual stacks; inline expansion of collapsed queries; best shots. */

const summary = (): StacksSummaryDTO => ({ ...summaryCounts(), ...passState() })

export const handlers: HandlerModule = {
  'stacks.summary': () => summary(),
  'stacks.get': ({ id }) => stackDto(id),
  'stacks.forPhoto': ({ photoId }) => stackForPhoto(photoId),
  'stacks.setExpanded'({ queryId, stackIds, all, expanded }) {
    if (queryId && !isCollapsed(queryId)) return { total: null, collapsed: false, expanded: [...expandedStacks] }
    const ids = all && queryId ? stacksInQuery(queryId) : (stackIds ?? [])
    for (const id of ids) {
      if (expanded) expandedStacks.add(id)
      else expandedStacks.delete(id)
    }
    return { total: queryId ? recollapse(queryId) : null, collapsed: true, expanded: [...expandedStacks] }
  },
  'stacks.create'({ sel, coverId }) {
    const ids = resolveSelection(sel, 10000)
    if (ids.length < 2) throw new RpcError('VALIDATION', t('core.stacks.selectTwo'))
    const r = createManual(ids, coverId)
    return { count: r.count, undoable: true, label: r.label, stackId: r.stackId }
  },
  'stacks.unstack'({ sel }) {
    const r = unstack(resolveSelection(sel, 100000))
    return { count: r.count, undoable: r.count > 0, label: r.label }
  },
  'stacks.remove'({ sel }) {
    const r = removeFromStack(resolveSelection(sel, 100000))
    return { count: r.count, undoable: r.count > 0, label: r.label }
  },
  'stacks.setCover'({ photoId }) {
    const r = setCover(photoId)
    return { count: r.count, undoable: r.count > 0, label: r.label }
  },
  'stacks.bestPreview': ({ sel }) => pickBestPreview(burstScope(sel ? resolveSelection(sel, 100000) : null)),
  async 'stacks.pickBest'({ sel, reject }) {
    return pickBestShots(burstScope(sel ? resolveSelection(sel, 100000) : null), reject)
  },
  'stacks.rescan': async () => {
    await passNow(true)
    return summary()
  },
  'stacks.partners': ({ ids, kinds }) => partners(ids, kinds)
}

export function init(): void {
  core.hooks.on('metadata.written', ({ photoId, record }) => {
    recordBurstTags(photoId, record.raw)
    // Bursts need camera/time from metadata: one pass after a batch settles, not one per photo.
    requestPass(15_000)
  })
  core.hooks.on('photos.added', () => requestPass(3000))
  core.hooks.on('photos.removed', () => {
    const touched = repairStacks()
    if (touched.length) stacksChanged(touched)
    requestPass(3000)
  })
  core.hooks.on('idle.tick', () => passIfChanged())
  core.hooks.on('settings.changed', ({ key }) => {
    if (key.startsWith('stacks.')) requestPass(500)
    if (key === 'grid.collapseStacks') core.emit('query.invalidated', { reason: 'stacks' })
  })
  // First pass after start-up: backfills burst tags and stacks libraries catalogued before stacking existed.
  setTimeout(() => void passNow(true), 15_000).unref?.()
}
