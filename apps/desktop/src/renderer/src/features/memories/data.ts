import { useCallback, useEffect, useRef, useState } from 'react'
import type { MemoriesHomeDTO, MemoryCardDTO } from '@shared/contract/memories'
import { errMessage, onEvent, rpc } from '../../lib/rpc'
import { reportError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { openTarget } from '../goto/savedActions'
import { localToday } from './day'

export const openCard = (c: MemoryCardDTO): void => openTarget({ source: c.source, rules: c.rules, text: '', label: c.label })

const REFRESH_EVENTS = ['library.changed', 'events.changed', 'people.changed', 'photo.changed', 'query.invalidated'] as const

/** memories.home for today; refreshed (debounced) when the library changes and when the date rolls over. */
export function useMemories(): { data: MemoriesHomeDTO | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<MemoriesHomeDTO | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const reload = useCallback(() => {
    const n = ++seq.current
    rpc('memories.home', { today: localToday() })
      .then((d) => {
        if (n !== seq.current) return
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => {
        // Shown in place of the screen when nothing is loaded yet; a failed refresh keeps the previous cards.
        reportError('memories.home', e)
        if (n === seq.current) setError(errMessage(e))
      })
  }, [])
  useEffect(() => {
    reload()
    let timer = 0
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(reload, 1500)
    }
    const offs = REFRESH_EVENTS.map((ev) => onEvent(ev, soon))
    const onFocus = () => {
      if (useApp.getState().nav.view === 'memories') soon()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearTimeout(timer)
      offs.forEach((o) => o())
      window.removeEventListener('focus', onFocus)
    }
  }, [reload])
  return { data, error, reload }
}
