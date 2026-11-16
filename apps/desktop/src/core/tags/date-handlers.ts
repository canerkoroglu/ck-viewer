import type { HandlerModule } from '@shared/contract'
import { core } from '../ctx'
import { resolveSelection } from '../query'
import { afterUserChange } from '../mutate'
import { pushUndo } from '../undo'
import { plural } from './changes'

/** `organize.shiftDate` RPC handler: shift or set capture dates and their time-zone offset (undoable, META-07). */

interface DateRow {
  id: number
  taken_local: number | null
  taken_offset_min: number | null
  taken_source: string | null
}

function writeDates(rows: DateRow[]): void {
  const q = core.sql.q('UPDATE photos SET taken_local = ?, taken_offset_min = ?, taken_source = ?, user_rev = user_rev + 1, updated_at = ? WHERE id = ?')
  const now = Date.now()
  core.sql.tx(() => {
    for (const r of rows) q.run(r.taken_local, r.taken_offset_min, r.taken_source, now, r.id)
  })
}

/** `UTC+05:30` / `UTC−03:00` / `UTC` for an offset in minutes. */
export function offsetLabel(offsetMin: number): string {
  if (offsetMin === 0) return 'UTC'
  const a = Math.abs(offsetMin)
  return `UTC${offsetMin < 0 ? '−' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
}

/** Result label prefix for a relative shift, e.g. `Shifted +1d 2h:` / `Shifted −30m:`. */
export function shiftLabel(deltaMinutes: number): string {
  const m = Math.abs(deltaMinutes)
  const parts = [Math.floor(m / 1440) && `${Math.floor(m / 1440)}d`, Math.floor((m % 1440) / 60) && `${Math.floor((m % 1440) / 60)}h`, m % 60 && `${m % 60}m`]
  return `Shifted ${deltaMinutes < 0 ? '−' : '+'}${parts.filter(Boolean).join(' ') || '0m'}:`
}

export const dateHandlers: HandlerModule = {
  async 'organize.shiftDate'({ sel, deltaMinutes, setLocal, offsetMin, keepInstant }) {
    const ids = resolveSelection(sel)
    if (!ids.length) return { count: 0, undoable: false, label: 'Nothing selected' }
    const prev = core.sql.all<DateRow>(
      'SELECT id, taken_local, taken_offset_min, taken_source FROM photos WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(ids)
    )
    const rows = prev.filter((r) => setLocal !== undefined || r.taken_local !== null)
    const next = rows.map((r) => {
      let local = setLocal !== undefined ? setLocal : r.taken_local! + (deltaMinutes ?? 0) * 60000
      // Same moment in a new zone: the wall clock moves by the offset change (unknown old offset → nothing to keep).
      if (offsetMin !== undefined && offsetMin !== null && keepInstant && r.taken_offset_min !== null) local += (offsetMin - r.taken_offset_min) * 60000
      return { id: r.id, taken_local: local, taken_offset_min: offsetMin !== undefined ? offsetMin : r.taken_offset_min, taken_source: 'user' }
    })
    writeDates(next)
    const changed = rows.map((r) => r.id)
    pushUndo({
      label: `Adjust date of ${plural(changed.length)}`,
      undo: async () => {
        writeDates(rows)
        await afterUserChange(changed)
      },
      redo: async () => {
        writeDates(next)
        await afterUserChange(changed)
      }
    })
    await afterUserChange(changed)
    const what =
      setLocal !== undefined
        ? 'Set date of'
        : deltaMinutes !== undefined
          ? shiftLabel(deltaMinutes)
          : offsetMin === null || offsetMin === undefined
            ? 'Cleared the time zone of'
            : `Set time zone ${offsetLabel(offsetMin)} on`
    return { count: changed.length, undoable: true, label: `${what} ${plural(changed.length)}` }
  }
}
