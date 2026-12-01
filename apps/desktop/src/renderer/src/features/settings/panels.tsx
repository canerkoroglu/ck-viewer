import { useCallback, useEffect, useState } from 'react'
import { FolderPlus, HardDrive, CloudOff, RefreshCw } from 'lucide-react'
import type { RootDTO } from '@shared/types'
import { native, onEvent, rpc } from '../../lib/rpc'
import { addFolder } from '../../lib/actions'
import { fmtCount } from '../../lib/format'
import { reportError, toastError } from '../../lib/report'
import { useApp } from '../../stores/app'
import { Button, Input, Toggle, cx } from '../../components/ui'
import { Badge, Choice, Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'
import { fmtDate } from '../fileops/form'
import { ScanPatterns } from './ScanPatterns'
import { LabelSettings } from '../metadata/LabelSettings'
import { ACCENT_PRESETS, DEFAULT_ACCENT, accentTones, type ThemeMode } from './appearance'
import { accentChoice, currentSystemAccent, setAccentChoice, setThemeMode, themeMode } from './theme'
import { getLocale, resolveLocale, t, type MessageKey } from '@shared/i18n'
import type { AppInfo } from '@shared/native'
import { logged } from '../../lib/report'
import { QuickActionGroup } from '../finder/QuickActionGroup'

/** Built-in settings panels: General, Library, Metadata, Performance. */

/** A swatch's pastel tone (the dark theme's fill: the light theme's pale fill would be too faint to tell apart). */
const swatch = (hex: string) => accentTones(hex).dark.fill

export function GeneralPanel() {
  const s = useSettings()
  const [theme, setTheme] = useState<ThemeMode>(themeMode)
  const [accent, setAccent] = useState(accentChoice)
  const folderViews = useApp((st) => Object.keys(st.viewMemory).length)
  const folderDefault = useApp((st) => st.folderDefault)
  const drag = s?.['drag.resized']
  return (
    <>
      <Group title={t('settings.general.appearance')}>
        <Choice<ThemeMode>
          label={t('settings.general.theme')}
          value={theme}
          onChange={(m) => {
            setThemeMode(m)
            setTheme(m)
          }}
          options={[
            { id: 'dark', title: t('settings.general.themeDark'), description: t('settings.general.themeDarkDesc') },
            { id: 'light', title: t('settings.general.themeLight'), description: t('settings.general.themeLightDesc') },
            { id: 'system', title: t('settings.general.themeSystem'), description: t('settings.general.themeSystemDesc') }
          ]}
        />
        <Field label={t('settings.general.accent')} description={t('settings.general.accentDesc')}>
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label={t('settings.general.accent')}>
            {[{ id: 'system', name: 'settings.general.accentNames.system' as MessageKey }, ...ACCENT_PRESETS].map((p) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={accent === p.id}
                aria-label={t(p.name)}
                title={t(p.name)}
                onClick={() => {
                  setAccentChoice(p.id)
                  setAccent(p.id)
                }}
                className={cx('h-5 w-5 rounded-full border border-line', accent === p.id && 'ring-2 ring-fg/70 ring-offset-1 ring-offset-panel')}
                // Swatches show the soft tone, not the raw colour.
                style={{
                  background:
                    p.id === 'system' ? `conic-gradient(${swatch(currentSystemAccent() ?? DEFAULT_ACCENT)} 0 50%, ${swatch('#8e8e93')} 50% 100%)` : swatch(p.id)
                }}
              />
            ))}
          </div>
        </Field>
      </Group>
      <LanguageGroup />
      <Group title={t('settings.general.startup')}>
        <Choice<'last' | 'browse' | 'memories'>
          label={t('settings.general.startWith')}
          value={s?.['app.startScreen'] ?? 'last'}
          disabled={!s}
          onChange={(v) => void setSetting('app.startScreen', v)}
          options={[
            { id: 'last', title: t('settings.general.startLast'), description: t('settings.general.startLastDesc') },
            { id: 'browse', title: t('settings.general.startBrowse') },
            { id: 'memories', title: t('settings.general.startMemories'), description: t('settings.general.startMemoriesDesc') }
          ]}
        />
      </Group>
      <Group title={t('settings.general.folderViews')}>
        <Field
          label={t('settings.general.rememberedPerFolder')}
          description={t('settings.general.rememberedDesc', {
            count: folderViews,
            countText: fmtCount(folderViews),
            hasDefault: folderDefault ? 'yes' : 'no'
          })}
        >
          <Button size="sm" onClick={() => useApp.getState().makeFolderDefault()}>
            {t('settings.general.useAsDefault')}
          </Button>
        </Field>
        {(folderViews > 0 || folderDefault) && (
          <Field label={t('settings.general.resetFolderViews')} description={t('settings.general.resetFolderViewsDesc')}>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                useApp.getState().setViewMemory({}, null)
                void setSetting('view.perSource', {})
                void setSetting('view.folderDefault', null)
              }}
            >
              {t('common.reset')}
            </Button>
          </Field>
        )}
      </Group>
      <Group title={t('settings.general.viewer')}>
        <Field label={t('settings.general.autoAdvance')} description={t('settings.general.autoAdvanceDesc')}>
          <Toggle
            label={t('settings.general.autoAdvance')}
            checked={s?.['viewer.autoAdvance'] ?? false}
            disabled={!s}
            onChange={(v) => void setSetting('viewer.autoAdvance', v)}
          />
        </Field>
      </Group>
      <Group title={t('settings.general.drag')}>
        <Field label={t('settings.general.dragLabel')} description={t('settings.general.dragDesc')} />
        <Field label={t('settings.general.longEdge')} description={t('settings.general.longEdgeDesc')}>
          <Input
            type="number"
            min={256}
            max={8192}
            step={64}
            className="w-24 tabular"
            disabled={!drag}
            defaultValue={drag?.longEdge ?? 2048}
            key={drag?.longEdge ?? 'x'}
            onBlur={(e) => {
              const v = Math.round(Number(e.target.value))
              if (drag && v >= 256 && v <= 8192 && v !== drag.longEdge) void setSetting('drag.resized', { ...drag, longEdge: v })
            }}
          />
        </Field>
        <Choice<'strip_gps' | 'all' | 'none'>
          label={t('settings.general.dragMetadata')}
          value={drag?.metadata ?? 'strip_gps'}
          disabled={!drag}
          onChange={(v) => drag && void setSetting('drag.resized', { ...drag, metadata: v })}
          options={[
            { id: 'strip_gps', title: t('settings.general.stripGps') },
            { id: 'all', title: t('settings.general.keepAll') },
            { id: 'none', title: t('settings.general.removeAll') }
          ]}
        />
      </Group>
      <QuickActionGroup />
    </>
  )
}

/** Settings › General › Language: System (resolved) or a catalog locale; takes effect at the next launch. */
function LanguageGroup() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  useEffect(() => void native('app.info', {}).then(setInfo).catch(logged('app.info')), [])
  if (!info) return null
  const value = chosen ?? info.language
  const names = new Intl.DisplayNames([getLocale()], { type: 'language' })
  const name = (tag: string) => names.of(tag) ?? tag
  const system = info.language === 'system' ? info.locale : resolveLocale(navigator.language)
  // The stored choice may already differ from this launch (changed earlier); compare what each would resolve to.
  const pending = (value === 'system' ? system : value) !== info.locale
  const choose = (language: string) => {
    setChosen(language)
    void native('app.setLanguage', { language }).catch((e: unknown) => toastError(e, 'app.setLanguage'))
  }
  return (
    <Group title={t('settings.general.language')}>
      <Choice<string>
        label={t('settings.general.language')}
        value={value}
        onChange={choose}
        options={[
          { id: 'system', title: t('settings.general.languageSystem', { name: name(system) }) },
          ...info.locales.map((l) => ({ id: l, title: name(l) }))
        ]}
      />
      {pending && (
        <Field label={t('settings.general.languageRestart')}>
          <Button size="sm" variant="primary" onClick={() => void native('app.relaunch', {}).catch(logged('app.relaunch'))}>
            {t('common.restartNow')}
          </Button>
        </Field>
      )}
    </Group>
  )
}

const STATUS_TONE: Record<RootDTO['status'], 'ok' | 'warn' | 'err' | 'muted'> = { online: 'ok', offline: 'warn', relocating: 'muted', removed: 'err' }

export function LibraryPanel() {
  const s = useSettings()
  const [roots, setRoots] = useState<RootDTO[] | null>(null)
  const load = useCallback(
    () =>
      void rpc('library.listRoots', {})
        .then((r) => setRoots(r.filter((x) => x.status !== 'removed')))
        .catch((e: unknown) => {
          reportError('library.listRoots', e)
          setRoots([])
        }),
    []
  )
  useEffect(() => {
    load()
    return onEvent('library.changed', load)
  }, [load])

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn()
      if (ok) useApp.getState().toast(ok, 'success')
    } catch (e) {
      toastError(e, 'library')
    }
  }
  const locate = async (r: RootDTO) => {
    const tok = await native('dialog.addFolder', {})
    if (tok)
      await run(() => rpc('library.relocateRoot', { id: r.id, pathToken: tok.token }), t('settings.library.nowPointsTo', { name: r.name, path: tok.path }))
  }
  const remove = async (r: RootDTO) => {
    const choice = await native('dialog.confirm', {
      message: t('settings.library.removeConfirm', { name: r.name }),
      detail: t('settings.library.removeDetail', { count: r.photoCount, countText: fmtCount(r.photoCount) }),
      buttons: [t('common.remove'), t('common.cancel')],
      destructive: true
    })
    if (choice === 0) await run(() => rpc('library.removeRoot', { id: r.id }), t('settings.library.removed', { name: r.name }))
  }

  return (
    <>
      <Group
        title={t('settings.library.folders')}
        right={
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void run(() => rpc('library.rescan', {}), t('settings.library.rescanningAll'))}
              disabled={!roots?.length}
            >
              <RefreshCw size={12} /> {t('settings.library.rescanAll')}
            </Button>
            <Button size="sm" variant="primary" onClick={() => void addFolder()}>
              <FolderPlus size={12} /> {t('settings.library.addFolder')}
            </Button>
          </div>
        }
      >
        {roots && !roots.length && <Field label={t('settings.library.noFolders')} description={t('settings.library.noFoldersDesc')} />}
        {roots?.map((r) => (
          <div key={r.id} className="px-4 py-3">
            <div className="flex items-center gap-2">
              {r.status === 'online' ? <HardDrive size={14} className="text-muted" /> : <CloudOff size={14} className="text-warn" />}
              <span className="font-medium">{r.name}</span>
              <Badge tone={STATUS_TONE[r.status]}>{t('settings.library.status', { status: r.status })}</Badge>
              <span className="flex-1" />
              <span className="text-[12px] text-muted tabular">
                {t('settings.library.photoCount', { count: r.photoCount, countText: fmtCount(r.photoCount) })}
              </span>
            </div>
            <div className="mt-0.5 truncate pl-[22px] text-[12px] text-muted" title={r.path}>
              {r.path}
            </div>
            <div className="mt-0.5 pl-[22px] text-[11px] text-faint">
              {t('settings.library.lastScan', { when: r.lastScanAt ? fmtDate(r.lastScanAt) : t('settings.library.never') })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 pl-[22px]">
              <label className="flex items-center gap-2 text-[12px]">
                <Toggle
                  label={t('settings.library.watchLabel', { name: r.name })}
                  checked={r.watch}
                  onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, watch: v }))}
                />
                {t('settings.library.watch')}
              </label>
              <label className="flex items-center gap-2 text-[12px]" title={s && !s['faces.enabled'] ? t('settings.library.facesOffGlobally') : undefined}>
                <Toggle
                  label={t('settings.library.facesLabel', { name: r.name })}
                  checked={r.facesEnabled}
                  onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, facesEnabled: v }))}
                />
                {t('settings.library.faces')}
                {s && !s['faces.enabled'] && <span className="text-faint">{t('settings.library.offGlobally')}</span>}
              </label>
              <span className="flex-1" />
              <Button
                size="sm"
                onClick={() => void run(() => rpc('library.rescan', { rootId: r.id }), t('settings.library.rescanning', { name: r.name }))}
                disabled={r.status !== 'online'}
              >
                {t('settings.library.rescan')}
              </Button>
              <Button size="sm" onClick={() => void locate(r)} title={t('settings.library.locateTitle')}>
                {t('settings.library.locate')}
              </Button>
              <Button size="sm" variant="ghost" className="text-err hover:text-err" onClick={() => void remove(r)}>
                {t('common.remove')}
              </Button>
            </div>
          </div>
        ))}
      </Group>
      <ScanPatterns />
    </>
  )
}

export function MetadataPanel() {
  const s = useSettings()
  if (!s) return null
  const policy = s['metadata.writePolicy']
  return (
    <>
      <Group title={t('settings.metadata.whereSaved')}>
        <Choice<'catalog' | 'sidecar'>
          label={t('settings.metadata.writePolicy')}
          value={policy === 'catalog' ? 'catalog' : 'sidecar'}
          onChange={(v) => void setSetting('metadata.writePolicy', v)}
          options={[
            {
              id: 'sidecar',
              title: t('settings.metadata.sidecar'),
              description: t('settings.metadata.sidecarDesc')
            },
            {
              id: 'catalog',
              title: t('settings.metadata.catalog'),
              description: t('settings.metadata.catalogDesc')
            }
          ]}
        />
        {policy === 'embedded' && <Field label={t('settings.metadata.embedded')} description={t('settings.metadata.embeddedDesc')} />}
      </Group>
      <Group title={t('settings.metadata.naming')}>
        <Choice<'basename' | 'fullname'>
          label={t('settings.metadata.namingLabel')}
          value={s['metadata.sidecarNaming']}
          onChange={(v) => void setSetting('metadata.sidecarNaming', v)}
          disabled={policy === 'catalog'}
          options={[
            { id: 'basename', title: 'IMG_0001.xmp', description: t('settings.metadata.basenameDesc') },
            {
              id: 'fullname',
              title: 'IMG_0001.CR3.xmp',
              description: t('settings.metadata.fullnameDesc')
            }
          ]}
        />
      </Group>
      <LabelSettings />
    </>
  )
}

export function PerformancePanel() {
  const s = useSettings()
  if (!s) return null
  const cores = navigator.hardwareConcurrency || 8
  return (
    <>
      <Group title={t('settings.performance.background')}>
        <Field label={t('settings.performance.battery')} description={t('settings.performance.batteryDesc')}>
          <Toggle label={t('settings.performance.battery')} checked={s['perf.pauseOnBattery']} onChange={(v) => void setSetting('perf.pauseOnBattery', v)} />
        </Field>
        <Field label={t('settings.performance.idle')} description={t('settings.performance.idleDesc')}>
          <Toggle label={t('settings.performance.idle')} checked={s['perf.onlyWhenIdle']} onChange={(v) => void setSetting('perf.onlyWhenIdle', v)} />
        </Field>
        <Field label={t('settings.performance.workers')} description={t('settings.performance.workersDesc', { cores })}>
          <WorkerSlider value={s['perf.workers']} max={Math.min(32, Math.max(cores, 4))} />
        </Field>
      </Group>
      <Group title={t('settings.performance.ai')}>
        <Field label={t('settings.performance.gpu')} description={t('settings.performance.gpuDesc')}>
          <Toggle label={t('settings.performance.gpu')} checked={s['perf.gpu']} onChange={(v) => void setSetting('perf.gpu', v)} />
        </Field>
      </Group>
    </>
  )
}

/** Local value while dragging; the setting (which reconfigures the scheduler) is committed on release. */
function WorkerSlider({ value, max }: { value: number; max: number }) {
  const [v, setV] = useState(value)
  // A new committed value (from another window or after the scheduler clamps it) replaces the local one.
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    setV(value)
  }
  const commit = () => v !== value && void setSetting('perf.workers', v)
  return (
    <>
      <input
        type="range"
        min={1}
        max={max}
        value={v}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        aria-label={t('settings.performance.workers')}
        className="w-36 accent-[var(--ck-accent)]"
      />
      <span className="w-6 text-right tabular">{v}</span>
    </>
  )
}
