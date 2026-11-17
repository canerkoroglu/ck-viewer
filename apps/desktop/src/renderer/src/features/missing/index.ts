import type { MissingSelectionDTO } from '@shared/contract'
import { t } from '@shared/i18n'
import type { FeatureModule } from '../types'
import { registerPhotoMenu } from '../../components/contextMenu'
import { native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'

/**
 * Missing originals (LIB-07) from the photo context menu: "Locate File…" re-links the focused missing photo to a
 * file the user picks (fingerprint-checked in Core, confirm on mismatch), "Remove from Catalog…" drops the
 * selection's missing photos. Keeping them is the default (nothing to do).
 */

/** Missing photos of the selection the menu was opened for (set by `items`, used by `run`). */
let current: MissingSelectionDTO = { ids: [], focus: null }

async function locate(target: NonNullable<MissingSelectionDTO['focus']>): Promise<void> {
  const ext = target.name.includes('.') ? target.name.slice(target.name.lastIndexOf('.') + 1).toLowerCase() : ''
  const picked = await native('dialog.openFile', {
    title: t('missing.locateTitle', { name: target.name, path: target.path }),
    filters: ext
      ? [
          { name: ext.toUpperCase(), extensions: [ext] },
          { name: t('missing.allFiles'), extensions: ['*'] }
        ]
      : undefined
  })
  if (!picked) return
  let r = await rpc('library.locateFile', { photoId: target.id, pathToken: picked.token })
  if (r.status === 'confirm') {
    const detail: string[] = []
    if (r.mismatch) detail.push(t('missing.mismatch'))
    if (r.replaces) detail.push(t('missing.replaces', { name: r.replaces.name }))
    const choice = await native('dialog.confirm', {
      message: t('missing.relinkConfirm', { name: target.name, path: picked.path }),
      detail: detail.join('\n\n'),
      buttons: [t('missing.relink'), t('common.cancel')]
    })
    if (choice !== 0) return
    r = await rpc('library.confirmLocate', { confirm: r.confirm })
  }
  useApp.getState().toast(t('missing.relinked', { name: target.name }), 'success')
}

async function remove(ids: number[]): Promise<void> {
  const choice = await native('dialog.confirm', {
    message: t('missing.removeConfirm', { count: ids.length }),
    detail: t('missing.removeDetail'),
    buttons: [t('common.remove'), t('common.cancel')],
    destructive: true
  })
  if (choice !== 0) return
  const r = await rpc('library.purgeMissing', { ids })
  useApp.getState().toast(t('missing.removed', { count: r.removed }), 'success')
}

export const feature: FeatureModule = {
  id: 'missing',
  init() {
    registerPhotoMenu({
      async items() {
        const sel = selectionDto()
        current = sel
          ? await rpc('library.missingIn', { sel, focusId: useApp.getState().focusId }).catch((e: unknown) => {
              toastError(e, 'library.missingIn')
              return { ids: [], focus: null }
            })
          : { ids: [], focus: null }
        if (!current.ids.length) return []
        return [
          ...(current.focus ? [{ id: 'missing:locate', label: t('missing.locateFile') }] : []),
          { id: 'missing:remove', label: current.ids.length > 1 ? t('missing.removeMany', { count: current.ids.length }) : t('missing.removeOne') }
        ]
      },
      async run(id) {
        const { focus, ids } = current
        try {
          if (id === 'missing:locate' && focus) await locate(focus)
          else if (id === 'missing:remove' && ids.length) await remove(ids)
          else return false
        } catch (e) {
          toastError(e, id)
        }
        return true
      }
    })
  }
}
