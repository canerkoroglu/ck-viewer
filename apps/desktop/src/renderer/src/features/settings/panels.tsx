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
import { ACCENT_PRESETS, type ThemeMode } from './appearance'
import { accentChoice, currentSystemAccent, setAccentChoice, setThemeMode, themeMode } from './theme'

/** Built-in settings panels: General, Library, Metadata, Performance. */

export function GeneralPanel() {
  const s = useSettings()
  const [theme, setTheme] = useState<ThemeMode>(themeMode)
  const [accent, setAccent] = useState(accentChoice)
  const folderViews = useApp((st) => Object.keys(st.viewMemory).length)
  const folderDefault = useApp((st) => st.folderDefault)
  const drag = s?.['drag.resized']
  return (
    <>
      <Group title="Appearance">
        <Choice<ThemeMode>
          label="Theme"
          value={theme}
          onChange={(m) => {
            setThemeMode(m)
            setTheme(m)
          }}
          options={[
            { id: 'dark', title: 'Dark', description: 'Neutral dark grey so photos are not colour-shifted (recommended).' },
            { id: 'light', title: 'Light', description: 'The viewer, Quick Look and slideshow stay dark.' },
            { id: 'system', title: 'System', description: 'Follow the macOS appearance setting, including automatic switching.' }
          ]}
        />
        <Field label="Accent colour" description="Selection, focus rings and buttons. System follows System Settings › Appearance.">
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Accent colour">
            {[{ id: 'system', name: 'System' }, ...ACCENT_PRESETS].map((p) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={accent === p.id}
                aria-label={p.name}
                title={p.name}
                onClick={() => {
                  setAccentChoice(p.id)
                  setAccent(p.id)
                }}
                className={cx('h-5 w-5 rounded-full border border-line', accent === p.id && 'ring-2 ring-fg/70 ring-offset-1 ring-offset-panel')}
                style={{
                  background: p.id === 'system' ? `conic-gradient(${currentSystemAccent() ?? '#0a84ff'} 0 50%, #8e8e93 50% 100%)` : p.id
                }}
              />
            ))}
          </div>
        </Field>
      </Group>
      <Group title="Startup">
        <Choice<'last' | 'browse' | 'memories'>
          label="Start with"
          value={s?.['app.startScreen'] ?? 'last'}
          disabled={!s}
          onChange={(v) => void setSetting('app.startScreen', v)}
          options={[
            { id: 'last', title: 'Last session', description: 'The folder or view you had open, with its filters, search, selection and scroll position.' },
            { id: 'browse', title: 'All Photos' },
            { id: 'memories', title: 'Memories', description: 'The “For You” screen with trips and on-this-day photos.' }
          ]}
        />
      </Group>
      <Group title="Folder views">
        <Field
          label="Remembered per folder"
          description={
            <>
              Layout, sort, tile style and thumbnail size are remembered for each folder you change them in
              {folderViews > 0 ? ` (${fmtCount(folderViews)} remembered)` : ''}. Folders without their own options use{' '}
              {folderDefault ? 'the folder default' : 'the same options as All Photos'}.
            </>
          }
        >
          <Button size="sm" onClick={() => useApp.getState().makeFolderDefault()}>
            Use current as default for all folders
          </Button>
        </Field>
        {(folderViews > 0 || folderDefault) && (
          <Field label="Reset folder views" description="Forget every folder’s own options and the folder default.">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                useApp.getState().setViewMemory({}, null)
                void setSetting('view.perSource', {})
                void setSetting('view.folderDefault', null)
              }}
            >
              Reset
            </Button>
          </Field>
        )}
      </Group>
      <Group title="Viewer">
        <Field
          label="Auto-advance after rating"
          description="Move to the next photo after setting stars, a label or a flag in the viewer (Lightroom-style). Holding Caps Lock does the same temporarily."
        >
          <Toggle
            label="Auto-advance after rating"
            checked={s?.['viewer.autoAdvance'] ?? false}
            disabled={!s}
            onChange={(v) => void setSetting('viewer.autoAdvance', v)}
          />
        </Field>
      </Group>
      <Group title="Drag to other apps">
        <Field
          label="⌥-drag / ⌥⇧-drag"
          description="⌥-drag photos to Finder, Mail or Messages to hand over the originals. ⌥⇧-drag hands over resized JPEG copies (up to 50 photos)."
        />
        <Field label="Resized copies: long edge" description="Pixels on the longer side.">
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
          label="Resized copies: metadata"
          value={drag?.metadata ?? 'strip_gps'}
          disabled={!drag}
          onChange={(v) => drag && void setSetting('drag.resized', { ...drag, metadata: v })}
          options={[
            { id: 'strip_gps', title: 'Keep metadata, remove location (recommended)' },
            { id: 'all', title: 'Keep all metadata' },
            { id: 'none', title: 'Remove all metadata' }
          ]}
        />
      </Group>
    </>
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
    const t = await native('dialog.addFolder', {})
    if (t) await run(() => rpc('library.relocateRoot', { id: r.id, pathToken: t.token }), `“${r.name}” now points to ${t.path}`)
  }
  const remove = async (r: RootDTO) => {
    const choice = await native('dialog.confirm', {
      message: `Remove “${r.name}” from the library?`,
      detail: `${fmtCount(r.photoCount)} photos will be removed from the catalog, including ratings, tags and faces stored only in CK Viewer. Files on disk are not touched.`,
      buttons: ['Remove', 'Cancel'],
      destructive: true
    })
    if (choice === 0) await run(() => rpc('library.removeRoot', { id: r.id }), `Removed “${r.name}”`)
  }

  return (
    <>
      <Group
        title="Folders"
        right={
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => void run(() => rpc('library.rescan', {}), 'Rescanning all folders…')} disabled={!roots?.length}>
              <RefreshCw size={12} /> Rescan all
            </Button>
            <Button size="sm" variant="primary" onClick={() => void addFolder()}>
              <FolderPlus size={12} /> Add Folder…
            </Button>
          </div>
        }
      >
        {roots && !roots.length && <Field label="No folders yet" description="Photos stay where they are. CK Viewer catalogs them in place." />}
        {roots?.map((r) => (
          <div key={r.id} className="px-4 py-3">
            <div className="flex items-center gap-2">
              {r.status === 'online' ? <HardDrive size={14} className="text-muted" /> : <CloudOff size={14} className="text-warn" />}
              <span className="font-medium">{r.name}</span>
              <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
              <span className="flex-1" />
              <span className="text-[12px] text-muted tabular">{fmtCount(r.photoCount)} photos</span>
            </div>
            <div className="mt-0.5 truncate pl-[22px] text-[12px] text-muted" title={r.path}>
              {r.path}
            </div>
            <div className="mt-0.5 pl-[22px] text-[11px] text-faint">Last scan: {r.lastScanAt ? fmtDate(r.lastScanAt) : 'Never'}</div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 pl-[22px]">
              <label className="flex items-center gap-2 text-[12px]">
                <Toggle
                  label={`Watch ${r.name} for changes`}
                  checked={r.watch}
                  onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, watch: v }))}
                />
                Watch for changes
              </label>
              <label className="flex items-center gap-2 text-[12px]" title={s && !s['faces.enabled'] ? 'Face recognition is off globally' : undefined}>
                <Toggle
                  label={`Face recognition in ${r.name}`}
                  checked={r.facesEnabled}
                  onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, facesEnabled: v }))}
                />
                Faces{s && !s['faces.enabled'] && <span className="text-faint">(off globally)</span>}
              </label>
              <span className="flex-1" />
              <Button
                size="sm"
                onClick={() => void run(() => rpc('library.rescan', { rootId: r.id }), `Rescanning “${r.name}”…`)}
                disabled={r.status !== 'online'}
              >
                Rescan
              </Button>
              <Button size="sm" onClick={() => void locate(r)} title="Point this folder at its new location (moved or renamed drive)">
                Locate…
              </Button>
              <Button size="sm" variant="ghost" className="text-err hover:text-err" onClick={() => void remove(r)}>
                Remove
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
      <Group title="Where edits are saved">
        <Choice<'catalog' | 'sidecar'>
          label="Write policy"
          value={policy === 'catalog' ? 'catalog' : 'sidecar'}
          onChange={(v) => void setSetting('metadata.writePolicy', v)}
          options={[
            {
              id: 'sidecar',
              title: 'Catalog + XMP sidecar files (recommended)',
              description:
                'Ratings, labels, flags, keywords, titles and people are also written to .xmp files next to your photos, so Lightroom, Capture One, darktable and digiKam see them and nothing is lost if the catalog is deleted. Original files are never modified.'
            },
            {
              id: 'catalog',
              title: 'Catalog only',
              description: 'Edits stay in CK Viewer’s database. Nothing is written next to your photos. Use this for read-only drives or shared folders.'
            }
          ]}
        />
        {policy === 'embedded' && (
          <Field label="Embedded writing is not supported" description="CK Viewer never modifies originals. Choose one of the options above." />
        )}
      </Group>
      <Group title="Sidecar file naming">
        <Choice<'basename' | 'fullname'>
          label="Sidecar naming"
          value={s['metadata.sidecarNaming']}
          onChange={(v) => void setSetting('metadata.sidecarNaming', v)}
          disabled={policy === 'catalog'}
          options={[
            { id: 'basename', title: 'IMG_0001.xmp', description: 'Replaces the extension — the Adobe convention used by Lightroom, Bridge and Capture One.' },
            {
              id: 'fullname',
              title: 'IMG_0001.CR3.xmp',
              description: 'Appends .xmp — used by darktable and digiKam; keeps RAW+JPEG pairs from sharing one sidecar.'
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
      <Group title="Background processing">
        <Field
          label="Pause on battery"
          description="Face recognition, search indexing, duplicate hashing and video analysis wait while the Mac runs on battery power. Thumbnails and metadata keep updating."
        >
          <Toggle label="Pause on battery" checked={s['perf.pauseOnBattery']} onChange={(v) => void setSetting('perf.pauseOnBattery', v)} />
        </Field>
        <Field
          label="Only when idle"
          description="Run that heavy work only after a minute without keyboard or mouse input; it waits again as soon as you use the Mac."
        >
          <Toggle label="Only when idle" checked={s['perf.onlyWhenIdle']} onChange={(v) => void setSetting('perf.onlyWhenIdle', v)} />
        </Field>
        <Field
          label="Worker threads"
          description={`Parallel decode/analysis batches (applies right away). This Mac has ${cores} cores; leaving a few free keeps browsing smooth.`}
        >
          <WorkerSlider value={s['perf.workers']} max={Math.min(32, Math.max(cores, 4))} />
        </Field>
      </Group>
      <Group title="AI acceleration">
        <Field
          label="Use the GPU and Neural Engine"
          description="Runs face and search models with Core ML (DirectML on Windows). Turn off to use the CPU only, e.g. if a model misbehaves. Takes effect the next time CK Viewer starts."
        >
          <Toggle label="Use the GPU and Neural Engine" checked={s['perf.gpu']} onChange={(v) => void setSetting('perf.gpu', v)} />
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
        aria-label="Worker threads"
        className="w-36 accent-[var(--ck-accent)]"
      />
      <span className="w-6 text-right tabular">{v}</span>
    </>
  )
}
