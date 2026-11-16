import type { MissingSelectionDTO } from '@shared/contract'
import type { FeatureModule } from '../types'
import { registerPhotoMenu } from '../../components/contextMenu'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { toastError } from '../../lib/report'
import { selectionDto, useApp } from '../../stores/app'

/**
 * Missing originals (LIB-07) from the photo context menu: "Locate File…" re-links the focused missing photo to a
 * file the user picks (fingerprint-checked in Core, confirm on mismatch), "Remove from Catalog…" drops the
 * selection's missing photos. Keeping them is the default (nothing to do).
 */

/** Missing photos of the selection the menu was opened for (set by `items`, used by `run`). */
let current: MissingSelectionDTO = { ids: [], focus: null }

const photos = (n: number) => `${fmtCount(n)} missing ${n === 1 ? 'photo' : 'photos'}`

async function locate(target: NonNullable<MissingSelectionDTO['focus']>): Promise<void> {
  const ext = target.name.includes('.') ? target.name.slice(target.name.lastIndexOf('.') + 1).toLowerCase() : ''
  const picked = await native('dialog.openFile', {
    title: `Locate “${target.name}” (last seen at ${target.path})`,
    filters: ext
      ? [
          { name: ext.toUpperCase(), extensions: [ext] },
          { name: 'All Files', extensions: ['*'] }
        ]
      : undefined
  })
  if (!picked) return
  let r = await rpc('library.locateFile', { photoId: target.id, pathToken: picked.token })
  if (r.status === 'confirm') {
    const detail: string[] = []
    if (r.mismatch)
      detail.push(
        `The chosen file differs from the missing original (size or content). Ratings, tags and albums stay; thumbnail and metadata are refreshed from the chosen file.`
      )
    if (r.replaces) detail.push(`“${r.replaces.name}” is already catalogued as a separate photo. That entry is removed and its file attached to this photo.`)
    const choice = await native('dialog.confirm', {
      message: `Re-link “${target.name}” to ${picked.path}?`,
      detail: detail.join('\n\n'),
      buttons: ['Re-link', 'Cancel']
    })
    if (choice !== 0) return
    r = await rpc('library.confirmLocate', { confirm: r.confirm })
  }
  useApp.getState().toast(`Re-linked “${target.name}”`, 'success')
}

async function remove(ids: number[]): Promise<void> {
  const choice = await native('dialog.confirm', {
    message: `Remove ${photos(ids.length)} from the catalog?`,
    detail: 'Ratings, labels, tags, faces and album memberships stored only in CK Viewer are deleted. Files on disk are not touched.',
    buttons: ['Remove', 'Cancel'],
    destructive: true
  })
  if (choice !== 0) return
  const r = await rpc('library.purgeMissing', { ids })
  useApp.getState().toast(`Removed ${fmtCount(r.removed)} from the catalog`, 'success')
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
          ...(current.focus ? [{ id: 'missing:locate', label: 'Locate File…' }] : []),
          { id: 'missing:remove', label: current.ids.length > 1 ? `Remove ${photos(current.ids.length)} from Catalog…` : 'Remove from Catalog…' }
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
