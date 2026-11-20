import { getLocale } from '@shared/i18n'
import type { EventDTO } from '@shared/contract/events'

/** Pure formatting / grouping of events (shared by the sidebar section, the Events view and memories). */

const DAY_SHIFT = 4 * 3600_000

/** "10–13 May 2025" in the UI language (taken_local is wall clock stored as UTC; nights belong to the evening before). */
export function eventDates(e: Pick<EventDTO, 'start' | 'end'>): string {
  const fmt = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const a = new Date(e.start - DAY_SHIFT)
  const b = new Date(e.end - DAY_SHIFT)
  return a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10) ? fmt.format(a) : fmt.formatRange(a, b)
}

/** Events grouped by the (UTC) year they start in, in list order. */
export function eventsByYear<E extends Pick<EventDTO, 'start'>>(items: readonly E[]): [number, E[]][] {
  const m = new Map<number, E[]>()
  for (const e of items) {
    const y = new Date(e.start).getUTCFullYear()
    const list = m.get(y)
    if (list) list.push(e)
    else m.set(y, [e])
  }
  return [...m.entries()]
}
