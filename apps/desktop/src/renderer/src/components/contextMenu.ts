import type { MenuItemSpec } from '@shared/native'
import { native } from '../lib/rpc'
import { toastError } from '../lib/report'
import { revealFocused, setFlag, setHidden, setRating, toggleFavorite, trashSelection } from '../lib/actions'
import { useApp } from '../stores/app'

/**
 * Native context menu for photos (UI_UX §5). Feature modules contribute items through
 * `registerPhotoMenu` (e.g. Find Similar, Add to Album, Find Duplicates).
 */

export interface PhotoMenuExtension {
  items(): MenuItemSpec[] | Promise<MenuItemSpec[]>
  /** Return true when the extension handled the chosen id. */
  run(id: string): boolean | Promise<boolean>
}
const extensions: PhotoMenuExtension[] = []
export function registerPhotoMenu(ext: PhotoMenuExtension): void {
  extensions.push(ext)
}

export async function photoContextMenu(): Promise<void> {
  const st = useApp.getState()
  const extra = (await Promise.all(extensions.map((e) => e.items()))).flat()
  const items: MenuItemSpec[] = [
    { id: 'open', label: 'Open in Viewer' },
    { id: 'reveal', label: 'Reveal in Finder' },
    { id: 'default', label: 'Open in Default App' },
    { type: 'separator' },
    {
      label: 'Rating',
      submenu: [0, 1, 2, 3, 4, 5].map((n) => ({ id: `rate:${n}`, label: n ? '★'.repeat(n) : 'No rating', accelerator: String(n) }))
    },
    {
      label: 'Flag',
      submenu: [
        { id: 'flag:pick', label: 'Pick', accelerator: 'P' },
        { id: 'flag:reject', label: 'Reject', accelerator: 'X' },
        { id: 'flag:none', label: 'Unflag', accelerator: 'U' }
      ]
    },
    { id: 'fav', label: 'Toggle Favorite' },
    ...(extra.length ? [{ type: 'separator' as const }, ...extra] : []),
    { type: 'separator' },
    { id: 'hide', label: st.nav.source.kind === 'builtin' && st.nav.source.key === 'hidden' ? 'Unhide' : 'Hide' },
    { id: 'trash', label: 'Move to Trash…' }
  ]
  const chosen = await native('menu.popup', { items })
  if (!chosen) return
  for (const e of extensions) if (await e.run(chosen)) return
  const id = useApp.getState().focusId
  if (chosen === 'open') useApp.getState().set('viewerOpen', true)
  else if (chosen === 'reveal') await revealFocused()
  else if (chosen === 'default' && id !== null) await native('shell.openDefault', { id }).catch((e: unknown) => toastError(e, 'shell.openDefault'))
  else if (chosen.startsWith('rate:')) setRating(Number(chosen.slice(5)))
  else if (chosen.startsWith('flag:')) setFlag(chosen === 'flag:none' ? null : chosen === 'flag:pick' ? 'pick' : 'reject')
  else if (chosen === 'fav') toggleFavorite()
  else if (chosen === 'hide') setHidden(!(st.nav.source.kind === 'builtin' && st.nav.source.key === 'hidden'))
  else if (chosen === 'trash') await trashSelection()
}
