import { useCallback, useEffect, useState } from 'react'
import type { EventDTO, EventsListDTO } from '@shared/contract/events'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { useApp } from '../../stores/app'

/** Shared events data + formatting for the sidebar section and the Events view. */

export function useEvents(kind: 'all' | 'event' | 'trip', limit: number): { data: EventsListDTO | null; reload: () => void } {
  const [data, setData] = useState<EventsListDTO | null>(null)
  const reload = useCallback(
    () =>
      void rpc('events.list', { kind, limit })
        .then(setData)
        .catch(() => undefined),
    [kind, limit]
  )
  useEffect(() => {
    reload()
    const offs = [onEvent('events.changed', reload), window.ck.on('core.reconnected', reload)]
    return () => offs.forEach((o) => o())
  }, [reload])
  return { data, reload }
}

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const DAY_SHIFT = 4 * 3600_000

/** "10 – 13 May 2025" in the user's locale (taken_local is wall clock stored as UTC; nights belong to the evening before). */
export function eventDates(e: Pick<EventDTO, 'start' | 'end'>): string {
  const a = new Date(e.start - DAY_SHIFT)
  const b = new Date(e.end - DAY_SHIFT)
  return a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10) ? fmt.format(a) : fmt.formatRange(a, b)
}

export const openEvent = (e: Pick<EventDTO, 'id' | 'title'>) => useApp.getState().go({ view: 'browse', source: { kind: 'event', id: e.id }, label: e.title })

export async function renameEvent(id: number, title: string): Promise<void> {
  try {
    await rpc('events.rename', { id, title })
  } catch (e) {
    useApp.getState().toast(errMessage(e), 'error')
  }
}
