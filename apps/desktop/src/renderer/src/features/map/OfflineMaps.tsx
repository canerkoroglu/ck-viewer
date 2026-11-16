import { useEffect, useState } from 'react'
import { Download, MapPin, Pause, Play, Trash2 } from 'lucide-react'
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
    const t = setTimeout(
      () =>
        void rpc('geo.search', { text: q, limit: 8 })
          .then((r) => alive && setRes(r))
          .catch(logged('settings.maps.placeSearch')),
      150
    )
    return () => {
      alive = false
      clearTimeout(t)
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
            <MapPin size={12} className="text-muted" />
            <span className="text-[13px]">{p.name}</span>
            <span className="truncate text-[11px] text-faint">{[p.admin1, p.country].filter(Boolean).join(', ')}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

const BASE_LABEL: Record<MapPackDTO['base'], string> = { vector: 'Map', satellite: 'Satellite' }

function PackRow({ p, offline }: { p: MapPackDTO; offline: boolean }) {
  const run = (method: 'geo.packs.resume' | 'geo.packs.cancel' | 'geo.packs.delete') =>
    void rpc(method, { id: p.id }).catch((e: unknown) => toastError(e, method))
  const extras = [BASE_LABEL[p.base], `zoom ${p.minZoom}–${p.maxZoom}`, p.terrain && 'terrain', p.base === 'satellite' && p.buildings && '3D buildings']
  return (
    <div className="flex items-center gap-3 border-b border-line/50 px-4 py-2 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px]">{p.name}</span>
          {p.state === 'complete' && <Badge tone="ok">Offline ready</Badge>}
          {p.state === 'partial' && <Badge tone="warn">Incomplete</Badge>}
        </div>
        <div className="tabular truncate text-[11px] text-faint">
          {extras.filter(Boolean).join(' · ')} · {fmtBytes(p.bytes)}
          {p.state !== 'complete' && ` · ${fmtCount(p.done)} of ${fmtCount(p.total)}`}
          {p.failed > 0 && ` · ${fmtCount(p.failed)} failed`}
        </div>
        {p.state === 'downloading' && (
          <div className="mt-1">
            <Progress value={p.total ? p.done / p.total : 0} />
          </div>
        )}
      </div>
      {p.state === 'downloading' && (
        <IconButton label="Stop downloading" onClick={() => run('geo.packs.cancel')}>
          <Pause size={13} />
        </IconButton>
      )}
      {p.state === 'partial' && (
        <IconButton
          label={offline ? 'Turn off Offline mode to finish downloading' : 'Download missing tiles'}
          disabled={offline}
          onClick={() => run('geo.packs.resume')}
        >
          <Play size={13} />
        </IconButton>
      )}
      <IconButton label="Delete offline map" onClick={() => run('geo.packs.delete')}>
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
    <Group title="Offline Maps">
      <Field
        label="Built-in world map"
        description="A Natural Earth world map ships with the app, so the map always shows the whole world — even on a new Mac without a connection."
      >
        <Badge tone="ok">Included</Badge>
      </Field>
      <Field
        label="Offline areas"
        description={
          offline
            ? 'Offline mode is on: downloading is disabled. Downloaded areas keep working.'
            : `Download every map tile of an area for use without a connection. Downloaded areas never expire and don’t count toward the cache limit.${packs?.length ? ` ${fmtBytes(total)} in ${packs.length} area${packs.length === 1 ? '' : 's'}.` : ''} You can also use “Download This Area” on the map.`
        }
      >
        <Button size="sm" disabled={offline} onClick={() => setPicking(!picking)}>
          {picking ? (
            'Cancel'
          ) : (
            <>
              <Download size={12} /> Download Area…
            </>
          )}
        </Button>
      </Field>
      {picking && (
        <PlacePicker
          placeholder="Search a city or region to download"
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
