import { RpcError } from '@shared/rpc'
import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { registerSourceCompiler } from '../query'
import { listGroups, mergeIntoKeepers, resolveGroups, setKeeper, trashPlan } from '../dupes/actions'
import { requestScan, scanIfChanged, scanNow, summary } from '../dupes/scan'
import { removePhotos } from '../dupes/store'
import { initChash } from '../dupes/chash'

/** Duplicates and bulk resolution — feature module (handlers + init). */

const KIND_LABEL = { exact: 'Exact copies', size: 'Same size', content: 'Visual duplicates', near: 'Similar shots' } as const

export const handlers: HandlerModule = {
  'dupes.summary': ({ photoIds }) => summary(photoIds),
  'dupes.groups': (p) => listGroups(p),
  'dupes.scan': async () => {
    await scanNow()
    return summary()
  },
  'dupes.setKeeper': ({ groupId, photoId }) => setKeeper(groupId, photoId),
  'dupes.resolve': (t) => ({ groups: resolveGroups(t) }),
  'dupes.merge': (t) => mergeIntoKeepers(t),
  'dupes.trashPlan': (t) => trashPlan(t)
}

export function init(): void {
  initChash()
  registerSourceCompiler('dupgroup', (src) => {
    if (src.kind !== 'dupgroup') throw new RpcError('VALIDATION', 'dupgroup source expected')
    const g = core.sql.q('SELECT kind, keeper_photo_id FROM duplicate_groups WHERE id = ?').get(src.id) as
      | { kind: keyof typeof KIND_LABEL; keeper_photo_id: number | null }
      | undefined
    if (!g) throw new RpcError('NOT_FOUND', 'Duplicate group not found')
    const ids = (core.sql.q('SELECT photo_id FROM duplicate_members WHERE group_id = ?').raw(true).all(src.id) as [number][]).map((r) => r[0])
    const keeper = g.keeper_photo_id === null ? null : Math.trunc(Number(g.keeper_photo_id))
    return {
      rule: { field: 'ids', cmp: 'in', value: ids },
      // keeper is an integer read from the catalog, safe to inline
      order: `${keeper === null ? '' : `CASE WHEN p.id = ${keeper} THEN 0 ELSE 1 END, `}(p.width * p.height) DESC, p.id ASC`,
      label: `${KIND_LABEL[g.kind]} (${ids.length})`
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
