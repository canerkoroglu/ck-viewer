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
import { t } from '@shared/i18n'

/** Settings › Maintenance › Caches (SYS-04): disk use per kind, size caps, clear per kind, cache folder. */

const INFO: Record<CacheKind, { cap?: SettingsKey }> = {
  thumbnails: { cap: 'cache.thumbsGB' },
  previews: { cap: 'cache.previewsGB' },
  full: { cap: 'media.fullCacheGB' },
  proxies: { cap: 'media.proxyCacheGB' },
  faceCrops: {},
  embeddings: {}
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
      {t('settings.caches.cap')}
      <Input
        type="number"
        min={0.5}
        max={512}
        step={0.5}
        className="w-16 text-right"
        value={v}
        aria-label={t('settings.caches.capLabel', { key: k })}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      {t('settings.caches.gb')}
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
    const c = await native('dialog.confirm', {
      message: t(`settings.caches.clearConfirms.${kind}`),
      detail: t(`settings.caches.clearDetails.${kind}`),
      buttons: [t(`settings.caches.clearButtons.${kind}`), t('common.cancel')],
      destructive: true
    })
    if (c !== 0) return
    setBusy(kind)
    try {
      setStats(await rpc('cache.clear', { kind }))
      useApp.getState().toast(t(`settings.caches.cleared.${kind}`), 'success')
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
        title={t('settings.caches.title')}
        right={
          <Button size="sm" variant="ghost" onClick={load}>
            {t('settings.caches.refresh')}
          </Button>
        }
      >
        {!stats && <Field label={t('settings.caches.measuring')} />}
        {stats?.map((s) => {
          const info = INFO[s.kind]
          return (
            <Field
              key={s.kind}
              label={
                <span className="flex items-center gap-2">
                  {t(`settings.caches.kinds.${s.kind}`)}
                  <span className="text-[12px] text-muted tabular">
                    {fmtBytes(s.bytes)}
                    {s.items !== null && ` · ${fmtCount(s.items)}`}
                  </span>
                </span>
              }
              description={t(`settings.caches.descriptions.${s.kind}`)}
            >
              {info.cap && s.capGB !== null && <CapInput k={info.cap} value={s.capGB} onSaved={load} />}
              <Button
                size="sm"
                variant={s.kind === 'embeddings' ? 'danger' : 'default'}
                disabled={busy !== null || !s.bytes}
                onClick={() => void clear(s.kind)}
              >
                {t(busy === s.kind ? 'settings.caches.clearing' : 'settings.caches.clear')}
              </Button>
            </Field>
          )
        })}
      </Group>
      <Group title={t('settings.caches.location')}>
        <Field
          label={
            <span className="flex items-center gap-2">
              <span className="min-w-0 truncate font-mono text-[12px]" title={loc?.active}>
                {loc?.active ?? '…'}
              </span>
              {loc?.fallback && <Badge tone="warn">{t('settings.caches.unavailable')}</Badge>}
            </span>
          }
          description={
            <>
              {t(loc?.catalogManaged ? 'settings.caches.catalogManaged' : 'settings.caches.locationDesc')}
              {pending && <span className="mt-1 block text-warn">{t('settings.caches.nextStart', { path: loc.next })}</span>}
              {loc?.fallback && <span className="mt-1 block text-warn">{t('settings.caches.fallback', { path: loc.next })}</span>}
            </>
          }
        >
          {!loc?.catalogManaged && (
            <Button size="sm" onClick={() => void choose()}>
              <FolderOpen size={12} /> {t('settings.caches.choose')}
            </Button>
          )}
          {loc && !loc.isDefault && !loc.catalogManaged && (
            <Button size="sm" variant="ghost" onClick={() => void reset()}>
              <RotateCcw size={12} /> {t('settings.caches.useDefault')}
            </Button>
          )}
        </Field>
      </Group>
    </>
  )
}
