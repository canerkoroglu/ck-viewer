import type { FolderTargetDTO } from '@shared/contract'
import type { OpenedItem } from '@shared/native'
import { native, rpc } from '../../lib/rpc'
import { logged, reportError, toastError } from '../../lib/report'
import { tiles } from '../../lib/tiles'
import { useApp } from '../../stores/app'
import { sameSource } from '../../components/Sidebar'
import { goFolderTarget } from '../goto/actions'
import type { FeatureModule } from '../types'

/**
 * Finder integration: "Open With ▸ CK Viewer" on folders and photos, dock drops, `open -a`. A catalogued folder is
 * shown; a catalogued file is focused and opened in the viewer; anything else is offered as a new library folder
 * (a file's parent folder) and shown once the scan has reached it.
 */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info') => useApp.getState().toast(m, kind)
const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p

/** Resolves with the next opened query id (or null after 15 s). */
function nextQuery(prev: string | null): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>()
  const timer = window.setTimeout(() => {
    off()
    resolve(null)
  }, 15000)
  const off = useApp.subscribe((s) => {
    if (s.queryId && s.queryId !== prev) {
      window.clearTimeout(timer)
      off()
      resolve(s.queryId)
    }
  })
  return promise
}

/** Navigate to a folder target; with a photo, focus + select it there (and open the viewer). */
export async function showInLibrary(
  target: Pick<FolderTargetDTO, 'source' | 'label' | 'rootId' | 'ancestors'>,
  photoId: number | null,
  openViewer: boolean
): Promise<void> {
  const before = useApp.getState()
  const reopens = !sameSource(before.nav.source, target.source) || before.nav.view !== 'browse' || !!before.search || !!before.filters
  const pending = reopens ? nextQuery(before.queryId) : Promise.resolve(before.queryId)
  goFolderTarget(target)
  if (photoId === null) return
  const queryId = await pending
  if (!queryId) return
  const pos = await rpc('query.positionOf', { queryId, photoId })
  if (pos < 0) return toast('The photo is hidden or filtered out of this folder')
  tiles.ensure(pos - 50, pos + 50)
  const st = useApp.getState()
  st.select(photoId, pos, 'single')
  if (openViewer) st.set('viewerOpen', true)
}

function wait(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  window.setTimeout(resolve, ms)
  return promise
}

async function openItem(it: OpenedItem, navigate: boolean): Promise<void> {
  const r = await rpc('library.locatePath', { path: it.path })
  if (r.status === 'inside') {
    if (navigate) await showInLibrary(r.target, r.photoId, !it.isDir && r.photoId !== null)
    return
  }
  if (!r.exists) return
  const folder = it.folder.path
  const choice = await native('dialog.confirm', {
    message: `Add “${baseName(folder)}” to your library?`,
    detail: `${folder}\n\n${it.isDir ? '' : `“${baseName(it.path)}” is not in a library folder yet. `}Photos are catalogued in place — nothing is copied, moved or uploaded.`,
    buttons: ['Add Folder', 'Cancel']
  })
  if (choice !== 0) return
  const root = await rpc('library.addRoot', { pathToken: it.folder.token })
  toast(`Added “${root.name}”. Scanning in the background…`, 'success')
  void rpc('settings.set', { key: 'app.firstRunDone', value: true }).catch(logged('finder.firstRunDone'))
  if (!navigate) return
  // The scan registers the root folder within moments; locatePath then waits for the file's folder to be scanned.
  for (let tries = 0; tries < 20; tries++) {
    const at = await rpc('library.locatePath', { path: it.path })
    if (at.status === 'inside') return showInLibrary(at.target, at.photoId, !it.isDir && at.photoId !== null)
    await wait(500)
  }
}

let running: Promise<void> | null = null

/** Take every path main queued and handle them in order; only the last one navigates. A no-op until launch finishes (App calls it once booted). */
export function openPending(): Promise<void> {
  if (!useApp.getState().booted) return Promise.resolve()
  running ??= (async () => {
    try {
      for (;;) {
        const items = await native('app.takeOpened', {})
        if (!items.length) return
        for (const [k, it] of items.entries()) {
          try {
            await openItem(it, k === items.length - 1)
          } catch (e) {
            toastError(e, 'finder.open')
          }
        }
      }
    } catch (e) {
      // Main unreachable (window closing): nothing can be opened now.
      reportError('finder.takeOpened', e)
    } finally {
      running = null
    }
  })()
  return running
}

export const feature: FeatureModule = {
  id: 'finder',
  commands: { 'open-pending': () => void openPending() }
}
