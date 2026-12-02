import { useEffect, useState } from 'react'
import { Download, Landmark, MapPin, Pause, Play, Trash2 } from 'lucide-react'
import { t, type MessageKey } from '@shared/i18n'
import type { MapPackDTO, PlaceDTO } from '@shared/contract/geo'
import { onEvent, rpc } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { fmtBytes, fmtCount } from '../../lib/format'
import { Button, IconButton, Input, Progress } from '../../components/ui'
import { Badge, Field, Group } from '../settings/parts'
import { useSettings } from '../settings/useSettings'
import { openOfflineArea } from './OfflineAreaSheet'

/** Settings › Maps & Places: offline area packs (GEO-07) and the shared offline place picker. */

/** Offline (GeoNames) place search list; `onPick` receives the chosen place. */
export function PlacePicker({ placeholder, onPick }: { placeholder: string; onPick: (p: PlaceDTO) => void }) {
  const [q, setQ] = useState('')
  const [res, setRes] = useState<PlaceDTO[]>([])
  useEffect(() => {
    if (!q.trim()) return
    let alive = true
    const timer = setTimeout(
      () =>
        void rpc('geo.search', { text: q, limit: 8 })
          .then((r) => alive && setRes(r))
          .catch(logged('settings.maps.placeSearch')),
      150
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q])
  return (
    <div className="px-4 pb-3">
      <Input
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          if (!e.target.value.trim()) setRes([])
        }}
        placeholder={placeholder}
        className="w-full"
      />
      <div className="mt-1">
        {res.map((p) => (
          <button key={p.id} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-elev" onClick={() => onPick(p)}>
            {p.landmark ? <Landmark size={12} className="text-muted" /> : <MapPin size={12} className="text-muted" />}
            <span className="text-[13px]">{p.name}</span>
            <span className="truncate text-[11px] text-faint">{[p.admin1, p.country].filter(Boolean).join(', ')}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

const BASE_LABEL: Record<MapPackDTO['base'], MessageKey> = { vector: 'map.label.map', satellite: 'map.toolbar.satellite' }

function PackRow({ p, offline }: { p: MapPackDTO; offline: boolean }) {
  const run = (method: 'geo.packs.resume' | 'geo.packs.cancel' | 'geo.packs.delete') =>
    void rpc(method, { id: p.id }).catch((e: unknown) => toastError(e, method))
  const extras = [
    t(BASE_LABEL[p.base]),
    t('map.packs.zoom', { min: p.minZoom, max: p.maxZoom }),
    p.terrain && t('map.packs.terrain'),
    p.base === 'satellite' && p.buildings && t('map.packs.buildings')
  ]
  return (
    <div className="flex items-center gap-3 border-b border-line/50 px-4 py-2 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px]">{p.name}</span>
          {p.state === 'complete' && <Badge tone="ok">{t('map.packs.ready')}</Badge>}
          {p.state === 'partial' && <Badge tone="warn">{t('map.packs.incomplete')}</Badge>}
        </div>
        <div className="tabular truncate text-[11px] text-faint">
          {extras.filter(Boolean).join(' · ')} · {fmtBytes(p.bytes)}
          {p.state !== 'complete' && ` · ${t('map.packs.progress', { done: fmtCount(p.done), total: fmtCount(p.total) })}`}
          {p.failed > 0 && ` · ${t('map.packs.failed', { count: fmtCount(p.failed) })}`}
        </div>
        {p.state === 'downloading' && (
          <div className="mt-1">
            <Progress value={p.total ? p.done / p.total : 0} />
          </div>
        )}
      </div>
      {p.state === 'downloading' && (
        <IconButton label={t('map.packs.stop')} onClick={() => run('geo.packs.cancel')}>
          <Pause size={13} />
        </IconButton>
      )}
      {p.state === 'partial' && (
        <IconButton label={t(offline ? 'map.packs.resumeOffline' : 'map.packs.resume')} disabled={offline} onClick={() => run('geo.packs.resume')}>
          <Play size={13} />
        </IconButton>
      )}
      <IconButton label={t('map.packs.delete')} onClick={() => run('geo.packs.delete')}>
        <Trash2 size={13} />
      </IconButton>
    </div>
  )
}

export function OfflineMapsGroup() {
  const s = useSettings()
  const offline = s?.['privacy.offline'] ?? false
  const [packs, setPacks] = useState<MapPackDTO[] | null>(null)
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    const load = () => void rpc('geo.packs.list', {}).then(setPacks).catch(logged('settings.maps.packs'))
    load()
    return onEvent('geo.packs.changed', load)
  }, [])
  const total = (packs ?? []).reduce((n, p) => n + p.bytes, 0)
  return (
    <Group title={t('map.packs.title')}>
      <Field label={t('map.packs.builtIn')} description={t('map.packs.builtInDesc')}>
        <Badge tone="ok">{t('map.packs.included')}</Badge>
      </Field>
      <Field
        label={t('map.packs.areas')}
        description={
          offline ? t('map.packs.offlineDesc') : packs?.length ? t('map.packs.descSize', { size: fmtBytes(total), count: packs.length }) : t('map.packs.desc')
        }
      >
        <Button size="sm" disabled={offline} onClick={() => setPicking(!picking)}>
          {picking ? (
            t('common.cancel')
          ) : (
            <>
              <Download size={12} /> {t('map.packs.downloadArea')}
            </>
          )}
        </Button>
      </Field>
      {picking && (
        <PlacePicker
          placeholder={t('map.packs.search')}
          onPick={(p) => {
            setPicking(false)
            openOfflineArea({ center: { lat: p.lat, lon: p.lon }, name: [p.name, p.country].filter(Boolean).join(', ') })
          }}
        />
      )}
      {packs?.map((p) => (
        <PackRow key={p.id} p={p} offline={offline} />
      ))}
    </Group>
  )
}
