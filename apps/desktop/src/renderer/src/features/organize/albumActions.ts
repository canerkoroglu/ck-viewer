import type { AlbumDTO, SmartAlbumDTO } from '@shared/contract/tags'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { selectionDto } from '../../stores/app'
import { attempt, openSmartEditor, promptText, run, toast, useOverlay } from './data'

/** Album / album-folder / smart-album actions (create, context menus). */

export async function newAlbum(kind: 'album' | 'folder', parentId: number | null = null, withSelection = false): Promise<void> {
  const name = await promptText({
    title: kind === 'folder' ? t('organize.album.newFolderTitle') : t('organize.album.newTitle'),
    label: t('organize.name'),
    okLabel: t('organize.create'),
    initial: kind === 'folder' ? t('organize.album.defaultFolderName') : t('organize.album.defaultName')
  })
  if (!name) return
  const sel = withSelection ? selectionDto() : null
  const a = await attempt(() => rpc('albums.create', { name, kind, parentId, sel: sel ?? undefined }))
  if (a)
    toast(
      kind === 'folder' ? t('organize.album.createdFolder', { name: a.name }) : t('organize.album.created', { name: a.name, count: a.count }),
      'success',
      true
    )
}

export async function albumMenu(a: AlbumDTO): Promise<void> {
  const items =
    a.kind === 'folder'
      ? [
          { id: 'new-album', label: t('organize.menu.newAlbumInFolder') },
          { id: 'new-folder', label: t('organize.menu.newFolderInFolder') },
          { id: 'new-smart', label: t('organize.menu.newSmartInFolder') },
          { type: 'separator' as const },
          { id: 'rename', label: t('organize.menu.rename') },
          { id: 'top', label: t('organize.menu.moveToTop'), enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: t('organize.menu.deleteFolder') }
        ]
      : [
          { id: 'arrange', label: t('organize.menu.arrangePhotos'), enabled: a.count > 1 },
          { id: 'rename', label: t('organize.menu.rename') },
          { id: 'top', label: t('organize.menu.moveToTop'), enabled: a.parentId !== null },
          { type: 'separator' as const },
          { id: 'delete', label: t('organize.menu.deleteAlbum') }
        ]
  const r = await native('menu.popup', { items })
  if (r === 'new-album') await newAlbum('album', a.id)
  else if (r === 'new-folder') await newAlbum('folder', a.id)
  else if (r === 'new-smart') openSmartEditor({ parentAlbumId: a.id })
  else if (r === 'arrange') useOverlay.getState().set('arrangeAlbum', a)
  else if (r === 'top') await attempt(() => rpc('albums.move', { id: a.id, parentId: null }))
  else if (r === 'rename') {
    const name = await promptText({ title: t('organize.renameTitle', { name: a.name }), initial: a.name, okLabel: t('common.rename') })
    if (name && name !== a.name) await attempt(() => rpc('albums.rename', { id: a.id, name }))
  } else if (r === 'delete') {
    const folder = a.kind === 'folder'
    const ok = await native('dialog.confirm', {
      message: folder ? t('organize.album.deleteFolderConfirm', { name: a.name }) : t('organize.album.deleteAlbumConfirm', { name: a.name }),
      detail: folder ? t('organize.album.deleteFolderDetail') : t('organize.album.deleteAlbumDetail', { count: a.count }),
      buttons: [t('common.delete'), t('common.cancel')],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('albums.delete', { id: a.id }))
  }
}

export async function smartMenu(s: SmartAlbumDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'edit', label: t('organize.menu.editSmart') },
      { id: 'dup', label: t('organize.menu.duplicate') },
      { type: 'separator' },
      { id: 'delete', label: t('organize.menu.deleteSmart') }
    ]
  })
  if (r === 'edit') openSmartEditor({ id: s.id, name: s.name, rule: s.rule, parentAlbumId: s.parentAlbumId })
  else if (r === 'dup') await attempt(() => rpc('smart.duplicate', { id: s.id }))
  else if (r === 'delete') {
    const ok = await native('dialog.confirm', {
      message: t('organize.smart.deleteConfirm', { name: s.name }),
      detail: t('organize.smart.deleteDetail'),
      buttons: [t('common.delete'), t('common.cancel')],
      destructive: true
    })
    if (ok === 0) await run(() => rpc('smart.delete', { id: s.id }))
  }
}
