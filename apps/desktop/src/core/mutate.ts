import { core } from './ctx'
import { chunks, qs } from './util'
import { pushUndo } from './undo'
import { notifyChanged } from './tasks/media-tasks'

/** Columns of `photos` that user mutations may change (whitelist: never interpolate user input). */
export type UserColumn = 'rating' | 'color_label' | 'flag' | 'favorite' | 'hidden' | 'title' | 'caption' | 'creator' | 'copyright'
type Value = string | number | null

interface PrevValueRow {
  id: number
  v: Value
}

/** Emit the standard notifications after user-state changes. */
export async function afterUserChange(ids: number[], structural = true): Promise<void> {
  notifyChanged(ids)
  await core.hooks.emit('photos.userChanged', { ids })
  if (structural) core.emit('query.invalidated', { reason: 'edit' })
}

function apply(column: UserColumn, values: Map<number, Value>): void {
  const now = Date.now()
  const q = core.sql.q(`UPDATE photos SET ${column} = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?`)
  core.sql.tx(() => {
    for (const [id, v] of values) q.run(v, now, id)
  })
}

/** Set one user column for many photos with an undo entry capturing previous values. */
export async function setColumn(ids: number[], column: UserColumn, value: Value | ((prev: Value) => Value), label: string): Promise<number> {
  if (!ids.length) return 0
  const prev = new Map<number, Value>()
  for (const chunk of chunks(ids)) {
    const rows = core.sql.db.prepare<unknown[], PrevValueRow>(`SELECT id, ${column} AS v FROM photos WHERE id IN (${qs(chunk.length)})`).all(...chunk)
    for (const r of rows) prev.set(r.id, r.v)
  }
  const next = new Map<number, Value>()
  for (const [id, v] of prev) next.set(id, typeof value === 'function' ? value(v) : value)
  apply(column, next)
  const changed = [...prev.keys()]
  pushUndo({
    label,
    undo: async () => {
      apply(column, prev)
      await afterUserChange(changed)
    },
    redo: async () => {
      apply(column, next)
      await afterUserChange(changed)
    }
  })
  await afterUserChange(changed)
  return changed.length
}
