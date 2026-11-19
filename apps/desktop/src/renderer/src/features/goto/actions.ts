import type { FolderRef, FolderTargetDTO } from '@shared/contract'
import { t, type MessageKey } from '@shared/i18n'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

/** Folder-tree navigation from anywhere (Alt+↑/↓/←, breadcrumb, Go to): navigate and reveal in the sidebar. */

export function goFolderTarget(target: Pick<FolderTargetDTO, 'source' | 'label' | 'rootId' | 'ancestors'>, push = true): void {
  const st = useApp.getState()
  st.go({ view: 'browse', source: target.source, label: target.label }, push)
  if (target.source.kind === 'folder') st.reveal(target.rootId, target.ancestors)
}

/** The folder/root the grid shows, if any. */
export function currentFolderRef(): FolderRef | null {
  const { nav } = useApp.getState()
  if (nav.view !== 'browse') return null
  if (nav.source.kind === 'folder' || nav.source.kind === 'root') return { kind: nav.source.kind, id: nav.source.id }
  return null
}

const END_MESSAGE: Record<'next' | 'prev' | 'parent', MessageKey> = { next: 'goto.end.next', prev: 'goto.end.prev', parent: 'goto.end.parent' }

// Serialised so held-down Alt+↓ steps from the folder the previous step landed on.
let chain: Promise<void> = Promise.resolve()

/** Previous / next folder in sidebar order, or the parent folder. Outside folders, next/prev start at the tree's ends. */
export function stepFolder(dir: 'next' | 'prev' | 'parent'): Promise<void> {
  chain = chain.then(async () => {
    const st = useApp.getState()
    const from = currentFolderRef()
    if (dir === 'parent' && !from) return st.toast(t('goto.notFolder'))
    try {
      const target = await rpc('library.folderNav', { from, dir })
      if (!target) return st.toast(t(END_MESSAGE[dir]))
      goFolderTarget(target)
    } catch (e) {
      toastError(e, 'goto.stepFolder')
    }
  })
  return chain
}
