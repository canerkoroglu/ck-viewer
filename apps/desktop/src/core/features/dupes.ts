import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { registerSourceCompiler } from '../query'
import { listGroups, mergeIntoKeepers, resolveGroups, setKeeper, trashPlan } from '../dupes/actions'
import { requestScan, scanIfChanged, scanNow, summary } from '../dupes/scan'
import { removePhotos } from '../dupes/store'
import { initChash } from '../dupes/chash'
import { groupHead, visibleMemberIds } from '../dupes/queries'

/** Duplicates and bulk resolution — feature module (handlers + init). */

export const handlers: HandlerModule = {
  'dupes.summary': ({ photoIds }) => summary(photoIds),
  'dupes.groups': (p) => listGroups(p),
  'dupes.scan': async () => {
    await scanNow()
    return summary()
  },
  'dupes.setKeeper': ({ groupId, photoId }) => setKeeper(groupId, photoId),
  'dupes.resolve': (target) => ({ groups: resolveGroups(target) }),
  'dupes.merge': (target) => mergeIntoKeepers(target),
  'dupes.trashPlan': (target) => trashPlan(target)
}

export function init(): void {
  initChash()
  registerSourceCompiler('dupgroup', (src) => {
    if (src.kind !== 'dupgroup') throw new RpcError('VALIDATION', 'dupgroup source expected')
    const g = groupHead(src.id)
    if (!g) throw new RpcError('NOT_FOUND', t('core.dupes.groupNotFound'))
    const ids = visibleMemberIds(src.id)
    const keeper = g.keeper_photo_id === null ? null : Math.trunc(Number(g.keeper_photo_id))
    return {
      rule: { field: 'ids', cmp: 'in', value: ids },
      // keeper is an integer read from the catalog, safe to inline
      order: `${keeper === null ? '' : `CASE WHEN p.id = ${keeper} THEN 0 ELSE 1 END, `}(p.width * p.height) DESC, p.id ASC`,
      label: t('core.dupes.sourceLabel', { kind: t(`core.dupes.kinds.${g.kind}`), count: ids.length })
    }
  })
  core.hooks.on('photos.removed', ({ ids }) => {
    if (removePhotos(ids)) core.emit('dupes.changed', {})
  })
  core.hooks.on('photos.added', () => requestScan())
  core.hooks.on('idle.tick', () => scanIfChanged())
  core.hooks.on('settings.changed', ({ key }) => {
    if (key.startsWith('dupes.')) requestScan(2000)
  })
  // First pass shortly after start-up (cheap; reconciles with the stored groups).
  setTimeout(() => void scanNow(), 20_000).unref?.()
}
