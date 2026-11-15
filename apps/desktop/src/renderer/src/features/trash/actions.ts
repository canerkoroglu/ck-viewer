import type { TrashItemDTO } from '@shared/contract'
import { errMessage, native, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { showInLibrary } from '../finder'

/** Recently Deleted actions: Put Back (with conflict / Full Disk Access handling), Show in Trash, Empty from list. */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info', action?: { label: string; run: () => void }) => useApp.getState().toast(m, kind, action)

/** Put the items back one by one; stops at the first "can't list the Trash" (the answer is the same for all). */
export async function putBack(items: TrashItemDTO[]): Promise<void> {
  let restored = 0
  let last: { path: string; photoId: number | null } | null = null
  for (const it of items) {
    try {
      let r = await rpc('trash.putBack', { id: it.id })
      if (r.status === 'conflict') {
        const c = await native('dialog.confirm', {
          message: `“${it.name}” already exists in its original folder`,
          detail: `${r.path}\n\nKeep Both puts the photo back next to it under a new name, such as “${it.name.replace(/(\.[^.]+)?$/, ' 2$1')}”.`,
          buttons: ['Keep Both', 'Skip']
        })
        if (c !== 0) continue
        r = await rpc('trash.putBack', { id: it.id, onConflict: 'keepBoth' })
      }
      if (r.status === 'needs-access') {
        const c = await native('dialog.confirm', {
          message: 'CK Viewer can’t look inside the Trash',
          detail:
            'macOS lets only apps with Full Disk Access list the Trash. Allow CK Viewer in System Settings › Privacy & Security › Full Disk Access — ' +
            'or put the file back yourself in Finder (select it in the Trash › File › Put Back) and click Put Back here again: CK Viewer then re-links it and restores its rating, label, keywords and albums.',
          buttons: ['Open System Settings', 'Show Trash', 'Cancel']
        })
        if (c === 0) await native('shell.openFullDiskAccess', {})
        if (c === 1) await native('shell.showTrashed', { id: it.id })
        break
      }
      if (r.status === 'not-found') {
        toast(`“${it.name}” is no longer in the Trash (it may have been emptied)`, 'error', { label: 'Remove from List', run: () => void forget([it]) })
        continue
      }
      if (r.status === 'restored') {
        restored++
        last = { path: r.path, photoId: r.photoId }
      }
    } catch (e) {
      reportError('trash.putBack', e)
      toast(`${it.name}: ${errMessage(e)}`, 'error')
    }
  }
  if (!restored || !last) return
  const at = last
  toast(restored === 1 ? `Put back “${at.path.split('/').pop()}”` : `Put back ${restored} photos`, 'success', {
    label: 'Show',
    run: () =>
      void rpc('library.locatePath', { path: at.path })
        .then((l) => {
          if (l.status === 'inside') void showInLibrary(l.target, l.photoId, false)
        })
        .catch((e: unknown) => toastError(e, 'trash.showRestored'))
  })
}

export async function forget(items: TrashItemDTO[]): Promise<void> {
  if (!items.length) return
  try {
    const n = await rpc('trash.forget', { ids: items.map((i) => i.id) })
    toast(`Removed ${n} from Recently Deleted — the files stay in the Trash`)
  } catch (e) {
    toastError(e, 'trash.forget')
  }
}

export function showInTrash(it: TrashItemDTO): void {
  void native('shell.showTrashed', { id: it.id }).catch((e: unknown) => toastError(e, 'trash.showInTrash'))
}
