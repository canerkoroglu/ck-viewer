import { useCallback, useEffect, useState } from 'react'
import type { EventDTO, EventsListDTO } from '@shared/contract/events'
import { onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'

/** Shared events data + actions for the sidebar section and the Events view (formatting: ./format). */

export function useEvents(kind: 'all' | 'event' | 'trip', limit: number): { data: EventsListDTO | null; reload: () => void } {
  const [data, setData] = useState<EventsListDTO | null>(null)
  const reload = useCallback(() => void rpc('events.list', { kind, limit }).then(setData).catch(logged('events.list')), [kind, limit])
  useEffect(() => {
    reload()
    const offs = [onEvent('events.changed', reload), window.ck.on('core.reconnected', reload)]
    return () => offs.forEach((o) => o())
  }, [reload])
  return { data, reload }
}

export const openEvent = (e: Pick<EventDTO, 'id' | 'title'>) => useApp.getState().go({ view: 'browse', source: { kind: 'event', id: e.id }, label: e.title })

export async function renameEvent(id: number, title: string): Promise<void> {
  try {
    await rpc('events.rename', { id, title })
  } catch (e) {
    toastError(e, 'events.rename')
  }
}
