import type { MenuItemSpec } from '@shared/native'
import { t } from '@shared/i18n'
import { native } from '../lib/rpc'
import { toastError } from '../lib/report'
import { revealFocused, rotateSelection, setFlag, setHidden, setRating, toggleFavorite, trashSelection } from '../lib/actions'
import { useApp } from '../stores/app'

/**
 * Native context menus for photos (UI_UX §5) and sidebar folders. Feature modules contribute items through
 * `registerPhotoMenu` (e.g. Find Similar, Add to Album, Find Duplicates) and `registerFolderMenu` (Organize into Folders).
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

/** A folder or library folder (root) in the sidebar's Folders tree. */
export type FolderMenuTarget = { kind: 'folder'; id: number; rootId: number; name: string } | { kind: 'root'; id: number; name: string }

/** Folder context menu items contributed by feature modules (e.g. Organize into Folders). */
export interface FolderMenuExtension {
  items(target: FolderMenuTarget): MenuItemSpec[]
  /** Return true when the extension handled the chosen id. */
  run(id: string, target: FolderMenuTarget): boolean
}
const folderExtensions: FolderMenuExtension[] = []
export function registerFolderMenu(ext: FolderMenuExtension): void {
  folderExtensions.push(ext)
}

export function folderMenuItems(target: FolderMenuTarget): MenuItemSpec[] {
  return folderExtensions.flatMap((e) => e.items(target))
}

/** Runs an extension's item; false when no extension owns `id`. */
export function runFolderMenu(id: string, target: FolderMenuTarget): boolean {
  return folderExtensions.some((e) => e.run(id, target))
}

/** Context menu of a sub-folder (roots have their own menu in the sidebar, which includes these items). */
export async function folderContextMenu(target: FolderMenuTarget): Promise<void> {
  const items = folderMenuItems(target)
  if (!items.length) return
  const chosen = await native('menu.popup', { items })
  if (chosen) runFolderMenu(chosen, target)
}

export async function photoContextMenu(): Promise<void> {
  const st = useApp.getState()
  const extra = (await Promise.all(extensions.map((e) => e.items()))).flat()
  const items: MenuItemSpec[] = [
    { id: 'open', label: t('shell.photoMenu.open') },
    { id: 'reveal', label: t('shell.photoMenu.reveal') },
    { id: 'default', label: t('shell.photoMenu.openDefault') },
    { type: 'separator' },
    {
      label: t('shell.photoMenu.rating'),
      submenu: [0, 1, 2, 3, 4, 5].map((n) => ({ id: `rate:${n}`, label: n ? '★'.repeat(n) : t('shell.photoMenu.noRating'), accelerator: String(n) }))
    },
    {
      label: t('shell.photoMenu.flag'),
      submenu: [
        { id: 'flag:pick', label: t('shell.photoMenu.pick'), accelerator: 'P' },
        { id: 'flag:reject', label: t('shell.photoMenu.reject'), accelerator: 'X' },
        { id: 'flag:none', label: t('shell.photoMenu.unflag'), accelerator: 'U' }
      ]
    },
    { id: 'fav', label: t('shell.photoMenu.favorite') },
    { id: 'rotate:90', label: t('shell.photoMenu.rotateRight'), accelerator: 'CmdOrCtrl+R' },
    { id: 'rotate:-90', label: t('shell.photoMenu.rotateLeft'), accelerator: 'CmdOrCtrl+Alt+R' },
    ...(extra.length ? [{ type: 'separator' as const }, ...extra] : []),
    { type: 'separator' },
    { id: 'hide', label: st.nav.source.kind === 'builtin' && st.nav.source.key === 'hidden' ? t('shell.photoMenu.unhide') : t('shell.photoMenu.hide') },
    { id: 'trash', label: t('shell.photoMenu.trash') }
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
  else if (chosen === 'rotate:90' || chosen === 'rotate:-90') rotateSelection(chosen === 'rotate:90' ? 90 : -90)
  else if (chosen === 'hide') setHidden(!(st.nav.source.kind === 'builtin' && st.nav.source.key === 'hidden'))
  else if (chosen === 'trash') await trashSelection()
}
