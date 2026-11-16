import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, RotateCcw } from 'lucide-react'
import type { CacheKind, CacheStatDTO } from '@shared/contract/cache'
import type { SettingsKey } from '@shared/contract/settings'
import type { CacheLocationInfo } from '@shared/native'
import { native, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount } from '../../lib/format'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input } from '../../components/ui'
import { Badge, Field, Group } from './parts'
import { setSetting } from './useSettings'

/** Settings › Maintenance › Caches (SYS-04): disk use per kind, size caps, clear per kind, cache folder. */

const INFO: Record<CacheKind, { label: string; description: string; cap?: SettingsKey; clearDetail: string }> = {
  thumbnails: {
    label: 'Thumbnails',
    description: 'Grid tiles (thumbs.sqlite). Oldest are removed above the cap and re-rendered when you scroll to them.',
    cap: 'cache.thumbsGB',
    clearDetail: 'Thumbnails are rendered again from your originals as you browse; scrolling large folders is slower until then.'
  },
  previews: {
    label: 'Previews',
    description: 'Screen-sized images for the viewer and Quick Look.',
    cap: 'cache.previewsGB',
    clearDetail: 'Previews are rendered again when you open photos.'
  },
  full: {
    label: 'Full-resolution renders',
    description: 'RAW, HEIC and other formats decoded at full size for 100 % zoom.',
    cap: 'media.fullCacheGB',
    clearDetail: 'Full-size renders are made again when you zoom in.'
  },
  proxies: {
    label: 'Video proxies',
    description: 'Playable copies of videos the viewer cannot play directly.',
    cap: 'media.proxyCacheGB',
    clearDetail: 'Videos are converted again the next time you play them.'
  },
  faceCrops: {
    label: 'Face thumbnails',
    description: 'Small face crops shown in People.',
    clearDetail: 'Face thumbnails are cut again from the photos when People is shown.'
  },
  embeddings: {
    label: 'AI embeddings',
    description: 'Semantic-search and face-recognition vectors (vectors.sqlite). Needed for search by description and to recognise people.',
    clearDetail:
      'Semantic search and face recognition stop working until every photo has been analysed again, which runs in the background and can take hours for a large library. Names you gave people and confirmed faces are kept.'
  }
}

/** GB cap field, committed on blur / Enter. */
function CapInput({ k, value, onSaved }: { k: SettingsKey; value: number; onSaved: () => void }) {
  const [v, setV] = useState(String(value))
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    setV(String(value))
  }
  const commit = () => {
    const n = Number(v)
    if (!Number.isFinite(n) || n === value) return setV(String(value))
    // Lowering a cap evicts right away in Core; re-measure shortly after.
    void setSetting(k, Math.max(0.5, Math.min(512, n))).then(() => setTimeout(onSaved, 1500))
  }
  return (
    <label className="flex items-center gap-1 text-[12px] text-muted">
      Cap
      <Input
        type="number"
        min={0.5}
        max={512}
        step={0.5}
        className="w-16 text-right"
        value={v}
        aria-label={`${k} cap in GB`}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      GB
    </label>
  )
}

export function CachesSettings() {
  const [stats, setStats] = useState<CacheStatDTO[] | null>(null)
  const [busy, setBusy] = useState<CacheKind | null>(null)
  const [loc, setLoc] = useState<CacheLocationInfo | null>(null)
  const load = useCallback(() => void rpc('cache.stats', {}).then(setStats).catch(logged('cache.stats')), [])
  useEffect(() => {
    load()
    void native('cache.location', {}).then(setLoc).catch(logged('cache.location'))
  }, [load])

  const clear = async (kind: CacheKind) => {
    const info = INFO[kind]
    const c = await native('dialog.confirm', {
      message: `Clear ${info.label.toLowerCase()}?`,
      detail: info.clearDetail,
      buttons: [`Clear ${info.label}`, 'Cancel'],
      destructive: true
    })
    if (c !== 0) return
    setBusy(kind)
    try {
      setStats(await rpc('cache.clear', { kind }))
      useApp.getState().toast(`${info.label} cleared`, 'success')
    } catch (e) {
      toastError(e, 'cache.clear')
    } finally {
      setBusy(null)
    }
  }
  const choose = async () => {
    try {
      const r = await native('cache.chooseLocation', {})
      if (r) setLoc(r)
    } catch (e) {
      toastError(e, 'cache.chooseLocation')
    }
  }
  const reset = async () => {
    try {
      setLoc(await native('cache.resetLocation', {}))
    } catch (e) {
      toastError(e, 'cache.resetLocation')
    }
  }

  const pending = loc && loc.next !== loc.active && !loc.fallback
  return (
    <>
      <Group
        title="Caches"
        right={
          <Button size="sm" variant="ghost" onClick={load}>
            Refresh
          </Button>
        }
      >
        {!stats && <Field label="Measuring…" />}
        {stats?.map((s) => {
          const info = INFO[s.kind]
          return (
            <Field
              key={s.kind}
              label={
                <span className="flex items-center gap-2">
                  {info.label}
                  <span className="text-[12px] text-muted tabular">
                    {fmtBytes(s.bytes)}
                    {s.items !== null && ` · ${fmtCount(s.items)}`}
                  </span>
                </span>
              }
              description={info.description}
            >
              {info.cap && s.capGB !== null && <CapInput k={info.cap} value={s.capGB} onSaved={load} />}
              <Button
                size="sm"
                variant={s.kind === 'embeddings' ? 'danger' : 'default'}
                disabled={busy !== null || !s.bytes}
                onClick={() => void clear(s.kind)}
              >
                {busy === s.kind ? 'Clearing…' : 'Clear…'}
              </Button>
            </Field>
          )
        })}
      </Group>
      <Group title="Cache location">
        <Field
          label={
            <span className="flex items-center gap-2">
              <span className="min-w-0 truncate font-mono text-[12px]" title={loc?.active}>
                {loc?.active ?? '…'}
              </span>
              {loc?.fallback && <Badge tone="warn">Chosen folder unavailable</Badge>}
            </span>
          }
          description={
            <>
              Changing the folder takes effect the next time CK Viewer starts. The new folder starts empty: thumbnails and previews are rebuilt as you browse,
              and the old cache is deleted at that start (nothing is copied). Map tiles and AI embeddings stay in the app’s own folder.
              {pending && <span className="mt-1 block text-warn">From the next start: {loc.next}</span>}
              {loc?.fallback && (
                <span className="mt-1 block text-warn">The chosen folder ({loc.next}) could not be used at launch, so the default is in use.</span>
              )}
            </>
          }
        >
          <Button size="sm" onClick={() => void choose()}>
            <FolderOpen size={12} /> Choose…
          </Button>
          {loc && !loc.isDefault && (
            <Button size="sm" variant="ghost" onClick={() => void reset()}>
              <RotateCcw size={12} /> Use Default
            </Button>
          )}
        </Field>
      </Group>
    </>
  )
}
