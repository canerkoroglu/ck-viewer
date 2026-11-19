import { t } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

/** Undo of a journaled file batch (rename or organize), from a result toast or the file-operation history. */
export async function undoFileBatch(batchId: number): Promise<void> {
  const toast = useApp.getState().toast
  try {
    const r = await rpc('fileops.undoBatch', { batchId })
    toast(t('fileops.rename.undoToast', { label: r.label, done: r.done, failed: r.failed }), r.failed ? 'error' : 'success')
  } catch (e) {
    toastError(e, 'fileops.undoBatch')
  }
}
