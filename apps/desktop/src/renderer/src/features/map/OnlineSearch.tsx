import { useRef, useState } from 'react'
import { Globe } from 'lucide-react'
import { t } from '@shared/i18n'
import type { OnlinePlaceDTO } from '@shared/contract/geo'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { useSettings } from '../settings/useSettings'

/**
 * Opt-in online place search (GEO-08) next to the offline GeoNames results: one request per explicit search
 * (Enter or the "Search online" row), results always labeled as online with their provider.
 */

export const PROVIDER_LABEL: Record<OnlinePlaceDTO['provider'], string> = { photon: 'Photon', nominatim: 'Nominatim' }

export interface OnlineSearch {
  /** Online search is turned on in Settings (and the provider). */
  enabled: boolean
  offline: boolean
  provider: OnlinePlaceDTO['provider']
  results: OnlinePlaceDTO[] | null
  busy: boolean
  /** Run the search for `text` (no-op when disabled, offline or too short). */
  run: (text: string) => void
  reset: () => void
}

export function useOnlineSearch(): OnlineSearch {
  const s = useSettings()
  const enabled = s?.['geo.onlineSearch'] ?? false
  const offline = s?.['privacy.offline'] ?? false
  const provider = s?.['geo.onlineProvider'] ?? 'photon'
  const [results, setResults] = useState<OnlinePlaceDTO[] | null>(null)
  const [busy, setBusy] = useState(false)
  // Only the latest search (or reset) may apply its response: an earlier, slower request never shows under new text.
  const seq = useRef(0)
  const run = (text: string) => {
    if (!enabled || offline || text.trim().length < 2) return
    const mine = ++seq.current
    setBusy(true)
    void rpc('geo.searchOnline', { text: text.trim(), limit: 8 })
      .then((r) => mine === seq.current && setResults(r))
      .catch((e: unknown) => {
        if (mine !== seq.current) return
        setResults([])
        toastError(e, 'map.searchOnline')
      })
      .finally(() => mine === seq.current && setBusy(false))
  }
  const reset = () => {
    seq.current++
    setBusy(false)
    setResults(null)
  }
  return { enabled, offline, provider, results, busy, run, reset }
}

/** "Search online" row, then the online results (or the reason online search is unavailable). */
export function OnlineRows({ search, text, onPick }: { search: OnlineSearch; text: string; onPick: (p: OnlinePlaceDTO) => void }) {
  if (!search.enabled || text.trim().length < 2) return null
  const who = PROVIDER_LABEL[search.provider]
  if (search.offline) return <div className="px-2 py-1.5 text-[11px] text-faint">{t('map.online.unavailable')}</div>
  if (!search.results)
    return (
      <button
        // Keep focus in the search field (the map search closes its list on blur).
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => search.run(text)}
        disabled={search.busy}
        className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px] text-accent hover:bg-elev disabled:opacity-50"
      >
        <Globe size={13} className="shrink-0" />
        {search.busy ? t('map.online.searching', { who }) : t('map.online.searchFor', { text: text.trim(), who })}
      </button>
    )
  return (
    <>
      <div className="px-2 pb-0.5 pt-1.5 text-[11px] font-semibold text-muted">{t('map.online.results', { who })}</div>
      {search.results.map((p) => (
        <button
          key={p.id}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(p)}
          className="flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-elev"
        >
          <Globe size={13} className="mt-0.5 shrink-0 text-muted" />
          <span className="min-w-0">
            <span className="block truncate text-[13px]">{p.name}</span>
            <span className="block truncate text-[11px] text-faint">
              {p.detail ? `${p.detail} · ` : ''}
              {t('map.online.tag', { who })}
            </span>
          </span>
        </button>
      ))}
      {!search.results.length && <div className="px-2 py-1.5 text-[11px] text-faint">{t('map.online.none')}</div>}
    </>
  )
}
