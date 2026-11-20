import { t } from '@shared/i18n'
import type { HandlerModule } from '@shared/contract'
import type { XmpStatusDTO } from '@shared/contract/tags'
import type { OwnedField } from '@shared/xmp-owned'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { retryFailed } from '../scheduler'
import { notifyChanged } from '../tasks/media-tasks'
import { XMP_TASK, markXmpDirty, registerXmpTask, requeueDirty, sidecarEnabled } from '../xmp/sync'
import { conflictPhotoIds, conflictsOf, mergeState, resolveField, sourceDifferences } from '../xmp/owned'
import { revertInfo, revertPhoto } from '../xmp/revert'

/** XMP sidecar sync, conflicts (META-02/06) and revert (META-05) — feature module (handlers + init). */

const plural = (count: number) => t('common.photos', { count })

function status(): XmpStatusDTO {
  const pending = core.sql.val('SELECT count(*) AS n FROM photos WHERE xmp_synced_rev < user_rev') ?? 0
  const failed = core.sql.val(`SELECT count(*) AS n FROM processing_state WHERE task = ? AND status = 'failed'`, XMP_TASK) ?? 0
  const conflicts = core.sql.val('SELECT count(DISTINCT photo_id) AS n FROM xmp_conflicts') ?? 0
  return { enabled: sidecarEnabled(), pending, failed, conflicts }
}

/** Notifications after resolutions: refresh tiles/inspector, write sidecars that now need the CK value. */
function afterResolve(changed: number[], rewrite: number[]): void {
  if (rewrite.length) markXmpDirty(rewrite)
  if (!changed.length) return
  notifyChanged(changed)
  core.emit('query.invalidated', { reason: 'edit' })
}

export const handlers: HandlerModule = {
  'xmp.status': () => status(),
  'xmp.syncNow'({ sel }) {
    if (sel) markXmpDirty(resolveSelection(sel))
    else {
      retryFailed(XMP_TASK)
      requeueDirty()
    }
    return status()
  },

  'xmp.photoState'({ id }) {
    return {
      conflicts: [...conflictsOf(id).values()],
      differences: sourceDifferences(mergeState(id)),
      revert: revertInfo(id)
    }
  },

  'xmp.resolve'({ sel, action, field }) {
    const ids = conflictPhotoIds(resolveSelection(sel))
    const changed: number[] = []
    const rewrite: number[] = []
    for (const id of ids) {
      const fields: OwnedField[] = field ? [field] : [...conflictsOf(id).keys()]
      let touched = false
      for (const f of fields) {
        // Merge applies to keywords; other fields of a bulk merge keep their conflict.
        if (action === 'merge' && f !== 'keywords') continue
        if (!conflictsOf(id).has(f)) continue
        touched = true
        if (core.sql.tx(() => resolveField(id, f, action))) rewrite.push(id)
      }
      if (touched) changed.push(id)
    }
    afterResolve(changed, [...new Set(rewrite)])
    const key = action === 'keep' ? 'core.xmp.keptCatalog' : action === 'file' ? 'core.xmp.usedFile' : 'core.xmp.mergedKeywords'
    return { count: changed.length, undoable: false, label: t(key, { photos: plural(changed.length) }) }
  },

  'xmp.useEmbedded'({ id, field }) {
    const rewrite = core.sql.tx(() => resolveField(id, field, 'embedded'))
    afterResolve([id], rewrite ? [id] : [])
    return { count: 1, undoable: false, label: t('core.xmp.usingEmbedded') }
  },

  'xmp.conflictPhotos': () => conflictPhotoIds(),

  async 'xmp.revert'({ sel }) {
    const ids = resolveSelection(sel)
    let reverted = 0
    let skipped = 0
    let unavailable = 0
    for (const id of ids) {
      const r = await revertPhoto(id)
      if (r.reverted.length) reverted++
      if (r.skipped.length) skipped++
      if (r.unavailable) unavailable++
    }
    if (reverted) core.emit('query.invalidated', { reason: 'edit' })
    const parts = [t('core.xmp.reverted', { photos: plural(reverted) })]
    if (skipped) parts.push(t('core.xmp.revertSkipped', { photos: plural(skipped) }))
    if (unavailable) parts.push(t('core.xmp.revertUnavailable', { photos: plural(unavailable) }))
    return { count: reverted, undoable: false, label: parts.join(t('core.xmp.summarySeparator')) }
  }
}

export function init(): void {
  registerXmpTask()
}
