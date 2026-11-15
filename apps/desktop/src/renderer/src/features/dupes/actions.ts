import type { DupKind } from '@shared/contract/dupes'
import { native, rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { selectedIds, undoAction } from '../../lib/actions'
import { useApp } from '../../stores/app'

/** Duplicate resolution actions shared by the Duplicates view, menus and commands. */

export type DupTarget = { groupIds: number[] } | { filter: { kind?: DupKind; photoIds?: number[] } }

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info', undo = false) =>
  useApp.getState().toast(m, kind, undo ? { label: 'Undo', run: () => void undoAction() } : undefined)

/** Keep each group's keeper and move the other copies to the Trash (native confirmation lists count and size). */
export async function trashOthers(target: DupTarget): Promise<void> {
  try {
    const plan = await rpc('dupes.trashPlan', target)
    if (!plan.trash.length) return toast('Nothing to move to the Trash — every photo is a keeper')
    const r = await native('shell.trash', { ids: plan.trash })
    if (!r) return
    toast(
      `Moved ${r.trashed} ${r.trashed === 1 ? 'copy' : 'copies'} to Trash, kept the best of ${plan.groups === 1 ? 'the group' : `${plan.groups} groups`}${r.failed ? ` — ${r.failed} failed` : ''}`,
      r.failed ? 'error' : 'success'
    )
  } catch (e) {
    toastError(e, 'dupes.trashOthers')
  }
}

export async function mergeMetadata(target: DupTarget): Promise<void> {
  try {
    const r = await rpc('dupes.merge', target)
    if (!r.groups) return toast('Nothing to merge')
    toast(`Merged metadata into ${r.keepers} ${r.keepers === 1 ? 'keeper' : 'keepers'}`, 'success', true)
  } catch (e) {
    toastError(e, 'dupes.merge')
  }
}

export async function notDuplicates(target: DupTarget): Promise<void> {
  try {
    const r = await rpc('dupes.resolve', target)
    if (r.groups) toast(r.groups === 1 ? 'Marked as not duplicates' : `${r.groups} groups marked as not duplicates`, 'success', true)
  } catch (e) {
    toastError(e, 'dupes.resolve')
  }
}

/** Open the Duplicates view (optionally restricted to groups touching the selection) and run a fresh scan. */
export async function findDuplicates(ofSelection: boolean): Promise<void> {
  const st = useApp.getState()
  try {
    const photoIds = ofSelection ? await selectedIds() : undefined
    if (ofSelection && !photoIds?.length) return
    st.go({ view: 'duplicates', label: 'Duplicates', params: { photoIds, scan: Date.now() } })
  } catch (e) {
    toastError(e, 'dupes.find')
  }
}
