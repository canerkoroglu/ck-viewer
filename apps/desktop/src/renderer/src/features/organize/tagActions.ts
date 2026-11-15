import type { TagDTO } from '@shared/contract/tags'
import { native, rpc } from '../../lib/rpc'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { attempt, promptText, pushRecentTags, run, toast } from './data'

/** Tag actions shared by the sidebar and the Tag Manager (apply, create, context menu, delete). */

export async function applyTagToIds(tag: TagDTO, ids: number[]): Promise<void> {
  pushRecentTags([tag.id])
  await run(() => rpc('tags.apply', { sel: { include: ids }, tagIds: [tag.id] }))
}

export async function newTag(parentId: number | null = null): Promise<void> {
  const name = await promptText({ title: 'New Tag', label: 'Name (use “|” or “>” for a hierarchy, e.g. Places > Italy > Rome)', okLabel: 'Create' })
  if (name) await attempt(() => rpc('tags.create', { name, parentId }))
}

export async function tagMenu(t: TagDTO): Promise<void> {
  const r = await native('menu.popup', {
    items: [
      { id: 'child', label: 'New Child Tag…' },
      { id: 'rename', label: 'Rename…' },
      { id: 'top', label: 'Move to Top Level', enabled: t.parentId !== null },
      { id: 'manage', label: 'Show in Tag Manager' },
      { type: 'separator' },
      { id: 'delete', label: 'Delete Tag…' }
    ]
  })
  if (r === 'child') await newTag(t.id)
  else if (r === 'top') await attempt(() => rpc('tags.move', { id: t.id, parentId: null }))
  else if (r === 'manage') useApp.getState().go({ view: 'tags', label: 'Tags', params: { tagId: t.id } })
  else if (r === 'rename') {
    const name = await promptText({ title: `Rename “${t.name}”`, initial: t.name, okLabel: 'Rename' })
    if (name && name !== t.name) await attempt(() => rpc('tags.update', { id: t.id, name }))
  } else if (r === 'delete') await deleteTags([t])
}

export async function deleteTags(tags: TagDTO[]): Promise<void> {
  const photos = tags.reduce((n, t) => n + t.count, 0)
  if (photos > 0) {
    const ok = await native('dialog.confirm', {
      message: tags.length === 1 ? `Delete tag “${tags[0].name}”?` : `Delete ${tags.length} tags?`,
      detail: `The tag${tags.length === 1 ? '' : 's'} and all child tags are removed from ${fmtCount(photos)} photo assignments. You can undo this.`,
      buttons: ['Delete', 'Cancel'],
      destructive: true
    })
    if (ok !== 0) return
  }
  const r = await attempt(() => rpc('tags.delete', { ids: tags.map((t) => t.id) }))
  if (r) toast(`Deleted ${r.deleted} tag${r.deleted === 1 ? '' : 's'}`, 'success', true)
}
