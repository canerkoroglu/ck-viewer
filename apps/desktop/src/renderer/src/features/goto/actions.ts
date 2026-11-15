import type { FolderRef, FolderTargetDTO } from '@shared/contract'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

/** Folder-tree navigation from anywhere (Alt+↑/↓/←, breadcrumb, Go to): navigate and reveal in the sidebar. */

export function goFolderTarget(t: Pick<FolderTargetDTO, 'source' | 'label' | 'rootId' | 'ancestors'>, push = true): void {
  const st = useApp.getState()
  st.go({ view: 'browse', source: t.source, label: t.label }, push)
  if (t.source.kind === 'folder') st.reveal(t.rootId, t.ancestors)
}

/** The folder/root the grid shows, if any. */
export function currentFolderRef(): FolderRef | null {
  const { nav } = useApp.getState()
  if (nav.view !== 'browse') return null
  if (nav.source.kind === 'folder' || nav.source.kind === 'root') return { kind: nav.source.kind, id: nav.source.id }
  return null
}

const END_MESSAGE = { next: 'No next folder', prev: 'No previous folder', parent: 'Already at the top of this folder tree' } as const

// Serialised so held-down Alt+↓ steps from the folder the previous step landed on.
let chain: Promise<void> = Promise.resolve()

/** Previous / next folder in sidebar order, or the parent folder. Outside folders, next/prev start at the tree's ends. */
export function stepFolder(dir: 'next' | 'prev' | 'parent'): Promise<void> {
  chain = chain.then(async () => {
    const st = useApp.getState()
    const from = currentFolderRef()
    if (dir === 'parent' && !from) return st.toast('Not viewing a folder')
    try {
      const t = await rpc('library.folderNav', { from, dir })
      if (!t) return st.toast(END_MESSAGE[dir])
      goFolderTarget(t)
    } catch (e) {
      toastError(e, 'goto.stepFolder')
    }
  })
  return chain
}
