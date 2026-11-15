import type { AlbumDTO, SmartAlbumDTO } from '@shared/contract/tags'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { selectionDto } from '../../stores/app'
import { attempt, openSmartEditor, promptText, run, toast, useOverlay } from './data'

/** Album / album-folder / smart-album actions (create, context menus). */

export async function newAlbum(kind: 'album' | 'folder', parentId: number | null = null, withSelection = false): Promise<void> {
  const name = await promptText({
    title: kind === 'folder' ? 'New Album Folder' : 'New Album',
    label: 'Name',
    okLabel: 'Create',
    initial: kind === 'folder' ? 'New Folder' : 'New Album'
  })
  if (!name) return
  const sel = withSelection ? selectionDto() : null
  const a = await attempt(() => rpc('albums.create', { name, kind, parentId, sel: sel ?? undefined }))
  if (a) toast(`Created ${kind === 'folder' ? 'folder' : 'album'} “${a.name}”${a.count ? ` with ${fmtCount(a.count)} photos` : ''}`, 'success', true)
}

export async function albumMenu(a: AlbumDTO): Promise<void> {
  const items =
    a.kind === 'folder'
      ? [
          { id: 'new-album', label: 'New Album in Folder…' },
          { id: 'new-folder', label: 'New Folder in Folder…' },
          { id: 'new-smart', label: 'New Smart Album in Folder…' },
          { type: 'separator' as const },
          { id: 'rename', label: 'Rename…' },
          { id: 'top', label: 'Move to Top Level', enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: 'Delete Folder…' }
        ]
      : [
          { id: 'arrange', label: 'Arrange Photos…', enabled: a.count > 1 },
          { id: 'rename', label: 'Rename…' },
          { id: 'top', label: 'Move to Top Level', enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: 'Delete Album…' }
        ]
  const r = await native('menu.popup', { items })
  if (r === 'new-album') await newAlbum('album', a.id)
  else if (r === 'new-folder') await newAlbum('folder', a.id)
  else if (r === 'new-smart') openSmartEditor({ parentAlbumId: a.id })
  else if (r === 'arrange') useOverlay.getState().set('arrangeAlbum', a)
  else if (r === 'top') await attempt(() => rpc('albums.move', { id: a.id, parentId: null }))
  else if (r === 'rename') {
    const name = await promptText({ title: `Rename “${a.name}”`, initial: a.name, okLabel: 'Rename' })
    if (name && name !== a.name) await attempt(() => rpc('albums.rename', { id: a.id, name }))
  } else if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: `Delete ${a.kind === 'folder' ? 'folder' : 'album'} “${a.name}”?`,
      detail:
        a.kind === 'folder'
          ? 'Albums and smart albums inside it are deleted too. Photos stay in your library. You can undo this.'
          : `${fmtCount(a.count)} photos are removed from the album; they stay in your library. You can undo this.`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('albums.delete', { id: a.id }))
  }
}

export async function smartMenu(s: SmartAlbumDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'edit', label: 'Edit Smart Album…' },
      { id: 'dup', label: 'Duplicate' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Smart Album…' }
    ]
  })
  if (r === 'edit') openSmartEditor({ id: s.id, name: s.name, rule: s.rule, parentAlbumId: s.parentAlbumId })
  else if (r === 'dup') await attempt(() => rpc('smart.duplicate', { id: s.id }))
  else if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: `Delete smart album “${s.name}”?`,
      detail: 'Photos are not affected. You can undo this.',
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('smart.delete', { id: s.id }))
  }
}
