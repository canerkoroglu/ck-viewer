import type { TagDTO } from '@shared/contract/tags'
import { t } from '@shared/i18n'
import { native, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'
import { attempt, promptText, pushRecentTags, run, toast } from './data'

/** Tag actions shared by the sidebar and the Tag Manager (apply, create, context menu, delete). */

export async function applyTagToIds(tag: TagDTO, ids: number[]): Promise<void> {
  pushRecentTags([tag.id])
  await run(() => rpc('tags.apply', { sel: { include: ids }, tagIds: [tag.id] }))
}

export async function newTag(parentId: number | null = null): Promise<void> {
  const name = await promptText({ title: t('organize.tag.newTitle'), label: t('organize.tag.newLabel'), okLabel: t('organize.create') })
  if (name) await attempt(() => rpc('tags.create', { name, parentId }))
}

export async function tagMenu(tag: TagDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'child', label: t('organize.menu.newChildTag') },
      { id: 'rename', label: t('organize.menu.rename') },
      { id: 'top', label: t('organize.menu.moveToTop'), enabled: tag.parentId !== null },
      { id: 'manage', label: t('organize.menu.showInTagManager') },
      { type: 'separator' },
      { id: 'delete', label: t('organize.menu.deleteTag') }
    ]
  })
  if (r === 'child') await newTag(tag.id)
  else if (r === 'top') await attempt(() => rpc('tags.move', { id: tag.id, parentId: null }))
  else if (r === 'manage') useApp.getState().go({ view: 'tags', label: t('organize.tags'), params: { tagId: tag.id } })
  else if (r === 'rename') {
    const name = await promptText({ title: t('organize.renameTitle', { name: tag.name }), initial: tag.name, okLabel: t('common.rename') })
    if (name && name !== tag.name) await attempt(() => rpc('tags.update', { id: tag.id, name }))
  } else if (r === 'delete') await deleteTags([tag])
}

export async function deleteTags(tags: TagDTO[]): Promise<void> {
  const photos = tags.reduce((n, x) => n + x.count, 0)
  if (photos > 0) {
    const ok = await native('dialog.confirm', {
      message: t('organize.tag.deleteConfirm', { count: tags.length, name: tags[0].name }),
      detail: t('organize.tag.deleteDetail', { count: tags.length, photos }),
      buttons: [t('common.delete'), t('common.cancel')],
      destructive: true
    })
    if (ok !== 0) return
  }
  const r = await attempt(() => rpc('tags.delete', { ids: tags.map((x) => x.id) }))
  if (r) toast(t('organize.tag.deleted', { count: r.deleted }), 'success', true)
}
