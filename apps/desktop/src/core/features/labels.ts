import type { HandlerModule } from '@shared/contract'
import type { CustomLabelDTO } from '@shared/contract/metadata'
import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import { core } from '../ctx'
import { registerSourceCompiler, resolveSelection } from '../query'
import { notifyChanged } from '../tasks/media-tasks'
import { pushUndo } from '../undo'
import { fold } from '../util'

/** Custom labels (RATE-05): user-defined, catalog-only labels — CRUD, (un)assignment with undo, `label` source. */

const plural = (count: number) => t('common.photos', { count })

function list(): CustomLabelDTO[] {
  return core.sql.all<CustomLabelDTO>(
    `SELECT l.id, l.name, (SELECT count(*) FROM photo_custom_labels pcl WHERE pcl.label_id = l.id) AS count
     FROM custom_labels l ORDER BY l.name_fold`
  )
}

function byId(id: number): CustomLabelDTO {
  const l = list().find((x) => x.id === id)
  if (!l) throw new RpcError('NOT_FOUND', t('core.labels.notFound'))
  return l
}

function assertFree(name: string, except?: number): void {
  const other = core.sql.val('SELECT id FROM custom_labels WHERE name_fold = ? AND id IS NOT ?', fold(name), except ?? null)
  if (other !== undefined) throw new RpcError('CONFLICT', t('core.labels.exists', { name }))
}

function changed(photoIds: number[]): void {
  core.emit('labels.changed', {})
  if (!photoIds.length) return
  notifyChanged(photoIds)
  core.emit('query.invalidated', { reason: 'edit' })
}

/** Set (`on`) or clear the label on photos; returns the photos whose state changed. */
function apply(labelId: number, ids: number[], on: boolean): number[] {
  const q = on
    ? core.sql.q('INSERT OR IGNORE INTO photo_custom_labels(photo_id, label_id) VALUES (?, ?)')
    : core.sql.q('DELETE FROM photo_custom_labels WHERE photo_id = ? AND label_id = ?')
  return core.sql.tx(() => ids.filter((id) => q.run(id, labelId).changes > 0))
}

export const handlers: HandlerModule = {
  'labels.list': () => list(),
  'labels.create'({ name }) {
    assertFree(name)
    const id = Number(core.sql.q('INSERT INTO custom_labels(name, name_fold) VALUES (?, ?)').run(name, fold(name)).lastInsertRowid)
    changed([])
    return byId(id)
  },
  'labels.rename'({ id, name }) {
    byId(id)
    assertFree(name, id)
    core.sql.q('UPDATE custom_labels SET name = ?, name_fold = ? WHERE id = ?').run(name, fold(name), id)
    changed(core.sql.col('SELECT photo_id FROM photo_custom_labels WHERE label_id = ?', id))
  },
  'labels.delete'({ id }) {
    const photos = core.sql.col('SELECT photo_id FROM photo_custom_labels WHERE label_id = ?', id)
    core.sql.q('DELETE FROM custom_labels WHERE id = ?').run(id)
    changed(photos)
  },
  'labels.assign'({ sel, id, on }) {
    const label = byId(id)
    const ids = apply(id, resolveSelection(sel), on)
    pushUndo({
      label: t(on ? 'core.labels.assignUndo' : 'core.labels.unassignUndo', { photos: plural(ids.length) }),
      undo: () => changed(apply(id, ids, !on)),
      redo: () => changed(apply(id, ids, on))
    })
    changed(ids)
    return {
      count: ids.length,
      undoable: true,
      label: t(on ? 'core.labels.assigned' : 'core.labels.unassigned', { photos: plural(ids.length), name: label.name })
    }
  },
  'labels.ofPhoto': ({ id }) => core.sql.col('SELECT label_id FROM photo_custom_labels WHERE photo_id = ? ORDER BY label_id', id)
}

export function init(): void {
  registerSourceCompiler('label', (src) => {
    if (src.kind !== 'label') return {}
    const name = core.sql.val<string>('SELECT name FROM custom_labels WHERE id = ?', src.id)
    return { rule: { field: 'custom_label', cmp: 'has', value: [src.id] }, label: name }
  })
}
