import type { TrashItemDTO } from '@shared/contract'
import { t } from '@shared/i18n'
import { errMessage, native, rpc } from '../../lib/rpc'
import { reportError, toastError } from '../../lib/report'
import { baseName } from '../../lib/format'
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
          message: t('trash.conflictMessage', { name: it.name }),
          detail: t('trash.conflictDetail', { path: r.path, suggested: it.name.replace(/(\.[^.]+)?$/, ' 2$1') }),
          buttons: [t('trash.keepBoth'), t('trash.skip')]
        })
        if (c !== 0) continue
        r = await rpc('trash.putBack', { id: it.id, onConflict: 'keepBoth' })
      }
      if (r.status === 'needs-access') {
        const c = await native('dialog.confirm', {
          message: t('trash.accessMessage'),
          detail: t('trash.accessDetail'),
          buttons: [t('trash.openSystemSettings'), t('trash.showTrash'), t('common.cancel')]
        })
        if (c === 0) await native('shell.openFullDiskAccess', {})
        if (c === 1) await native('shell.showTrashed', { id: it.id })
        break
      }
      if (r.status === 'not-found') {
        toast(t('trash.notFound', { name: it.name }), 'error', { label: t('trash.removeFromList'), run: () => void forget([it]) })
        continue
      }
      if (r.status === 'restored') {
        restored++
        last = { path: r.path, photoId: r.photoId }
      }
    } catch (e) {
      reportError('trash.putBack', e)
      toast(t('trash.itemError', { name: it.name, error: errMessage(e) }), 'error')
    }
  }
  if (!restored || !last) return
  const at = last
  toast(restored === 1 ? t('trash.putBackOne', { name: baseName(at.path) }) : t('trash.putBackMany', { count: restored }), 'success', {
    label: t('common.show'),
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
    toast(t('trash.removed', { count: n }))
  } catch (e) {
    toastError(e, 'trash.forget')
  }
}

export function showInTrash(it: TrashItemDTO): void {
  void native('shell.showTrashed', { id: it.id }).catch((e: unknown) => toastError(e, 'trash.showInTrash'))
}
