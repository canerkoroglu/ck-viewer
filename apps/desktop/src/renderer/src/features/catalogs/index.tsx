import { useCallback, useEffect, useState } from 'react'
import { BookOpen, FolderOpen, Plus } from 'lucide-react'
import type { CatalogsInfo } from '@shared/native'
import { t } from '@shared/i18n'
import { native } from '../../lib/rpc'
import { logged, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button } from '../../components/ui'
import { Badge, Field, Group } from '../settings/parts'
import type { FeatureModule } from '../types'

/**
 * Catalogs (multiple / portable catalogs): Settings › Catalogs lists the open catalog and the known ones; the status
 * bar names the open catalog. Creating, opening and switching happen in main (native panels, checks, relaunch).
 */

const openSettings = () => useApp.getState().go({ view: 'settings', label: t('catalogs.settings.title'), params: { section: 'Catalogs' } })

let cached: CatalogsInfo | null = null
/** Catalog info for this launch (switching relaunches the app, so the open catalog never changes underneath). */
function useCatalogs(): [CatalogsInfo | null, (next: CatalogsInfo) => void, () => void] {
  const [info, setInfo] = useState<CatalogsInfo | null>(cached)
  const update = useCallback((next: CatalogsInfo) => {
    cached = next
    setInfo(next)
  }, [])
  const reload = useCallback(() => void native('catalog.info', {}).then(update).catch(logged('catalog.info')), [update])
  useEffect(reload, [reload])
  return [info, update, reload]
}

const run = (op: Promise<unknown>, what: string) => void op.catch((e: unknown) => toastError(e, what))

function volumeText(v: CatalogsInfo['current']['volume']): string {
  if (!v) return ''
  const kind = v.kind === 'internal' || v.kind === 'removable' || v.kind === 'network' ? v.kind : 'unknown'
  return t(`catalogs.settings.volume.${kind}`, { label: v.label })
}

function CatalogsPanel() {
  const [info, update, reload] = useCatalogs()
  const cur = info?.current
  return (
    <>
      <p className="mb-4 text-[12px] leading-[1.5] text-muted">{t('catalogs.settings.intro')}</p>
      <Group
        title={t('catalogs.settings.current')}
        right={
          <Button size="sm" variant="ghost" onClick={() => run(native('catalog.reveal', {}), 'catalog.reveal')}>
            <FolderOpen size={12} /> {t('catalogs.settings.reveal')}
          </Button>
        }
      >
        <Field label={<span className="font-semibold">{cur?.name ?? '…'}</span>} description={cur && volumeText(cur.volume)} />
        <Field
          label={t('catalogs.settings.location')}
          description={
            <span className="font-mono text-[11px] break-all" title={cur?.path}>
              {cur?.path ?? '…'}
            </span>
          }
        />
        <Field
          label={t('catalogs.settings.caches')}
          description={
            cur && (
              <>
                {cur.isDefault
                  ? t('catalogs.settings.cachesDefault')
                  : t(cur.cachesInside ? 'catalogs.settings.cachesInside' : 'catalogs.settings.cachesLocal')}
                <span className="mt-0.5 block font-mono text-[11px] break-all">{cur.cacheDir}</span>
              </>
            )
          }
        />
        <Field label={t('catalogs.settings.backups')} description={cur && <span className="font-mono text-[11px] break-all">{cur.backupDir}</span>} />
      </Group>
      <Group
        title={t('catalogs.settings.known')}
        right={
          <span className="flex gap-1.5">
            <Button size="sm" onClick={() => run(native('catalog.new', {}), 'catalog.new')}>
              <Plus size={12} /> {t('catalogs.settings.newCatalog')}
            </Button>
            <Button size="sm" onClick={() => run(native('catalog.open', {}).then(reload), 'catalog.open')}>
              <FolderOpen size={12} /> {t('catalogs.settings.openCatalog')}
            </Button>
          </span>
        }
      >
        {info?.catalogs.map((c) => (
          <Field
            key={c.key}
            label={
              <span className="flex items-center gap-2">
                {c.name}
                {c.current && <Badge tone="accent">{t('catalogs.settings.currentBadge')}</Badge>}
                {!c.available && <Badge tone="warn">{t('catalogs.settings.unavailable')}</Badge>}
              </span>
            }
            description={
              <span className="font-mono text-[11px] break-all" title={c.path}>
                {c.path}
              </span>
            }
          >
            {!c.current && (
              <Button size="sm" disabled={!c.available} onClick={() => run(native('catalog.switch', { key: c.key }), 'catalog.switch')}>
                {t('catalogs.settings.switch')}
              </Button>
            )}
            {c.available && (
              <Button size="sm" variant="ghost" onClick={() => run(native('catalog.reveal', { key: c.key }), 'catalog.reveal')}>
                {t('catalogs.settings.reveal')}
              </Button>
            )}
            {!c.current && !c.isDefault && (
              <Button size="sm" variant="ghost" onClick={() => run(native('catalog.forget', { key: c.key }).then(update), 'catalog.forget')}>
                {t('catalogs.settings.forget')}
              </Button>
            )}
          </Field>
        ))}
        <Field label={<span className="text-muted">{t('catalogs.settings.knownHint')}</span>} />
      </Group>
      <Group title={t('catalogs.settings.portableTitle')}>
        <p className="px-4 py-3 text-[12px] leading-[1.45] text-muted">{t('catalogs.settings.portable')}</p>
        <p className="px-4 py-3 text-[12px] leading-[1.45] text-muted">{t('catalogs.settings.faceKeys')}</p>
      </Group>
    </>
  )
}

/** Status bar: the open catalog's name once there is more than one catalog to tell apart. */
export function CatalogStatus() {
  const [info] = useCatalogs()
  if (!info || (info.current.isDefault && info.catalogs.length < 2)) return null
  return (
    <button className="flex max-w-[180px] items-center gap-1 hover:text-fg" onClick={openSettings} title={t('catalogs.status.open')}>
      <BookOpen size={11} className="shrink-0" />
      <span className="truncate">{t('catalogs.status.label', { name: info.current.name })}</span>
    </button>
  )
}

export const feature: FeatureModule = {
  id: 'catalogs',
  settings: [{ order: 5, title: 'Catalogs', label: 'catalogs.settings.title', Component: CatalogsPanel }],
  commands: { 'catalog-settings': openSettings }
}
