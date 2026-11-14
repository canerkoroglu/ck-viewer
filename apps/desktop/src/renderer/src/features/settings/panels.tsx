import { useCallback, useEffect, useState } from 'react'
import { FolderPlus, HardDrive, CloudOff, RefreshCw } from 'lucide-react'
import type { RootDTO } from '@shared/types'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { addFolder } from '../../lib/actions'
import { fmtCount } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, Toggle } from '../../components/ui'
import { Badge, Choice, Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'
import { setThemeMode, themeMode, type ThemeMode } from './theme'

/** Built-in settings panels: General, Library, Metadata, Performance. */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info') => useApp.getState().toast(m, kind)

export function GeneralPanel() {
  const s = useSettings()
  const [theme, setTheme] = useState<ThemeMode>(themeMode)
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
            { id: 'light', title: 'Light' },
            { id: 'system', title: 'System', description: 'Follow the macOS appearance setting.' }
          ]}
        />
      </Group>
      <Group title="Viewer">
        <Field
          label="Auto-advance after rating"
          description="Move to the next photo after setting stars, a label or a flag in the viewer (Lightroom-style). Holding Caps Lock does the same temporarily."
        >
          <Toggle label="Auto-advance after rating" checked={s?.['viewer.autoAdvance'] ?? false} disabled={!s} onChange={(v) => void setSetting('viewer.autoAdvance', v)} />
        </Field>
      </Group>
    </>
  )
}

function fmtWhen(ms: number | null): string {
  if (!ms) return 'Never'
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

const STATUS_TONE: Record<RootDTO['status'], 'ok' | 'warn' | 'err' | 'muted'> = { online: 'ok', offline: 'warn', relocating: 'muted', removed: 'err' }

export function LibraryPanel() {
  const s = useSettings()
  const [roots, setRoots] = useState<RootDTO[] | null>(null)
  const load = useCallback(() => void rpc('library.listRoots', {}).then((r) => setRoots(r.filter((x) => x.status !== 'removed'))).catch(() => setRoots([])), [])
  useEffect(() => {
    load()
    return onEvent('library.changed', load)
  }, [load])

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn()
      if (ok) toast(ok, 'success')
    } catch (e) {
      toast(errMessage(e), 'error')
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
            <div className="mt-0.5 pl-[22px] text-[11px] text-faint">Last scan: {fmtWhen(r.lastScanAt)}</div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 pl-[22px]">
              <label className="flex items-center gap-2 text-[12px]">
                <Toggle label={`Watch ${r.name} for changes`} checked={r.watch} onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, watch: v }))} />
                Watch for changes
              </label>
              <label className="flex items-center gap-2 text-[12px]" title={s && !s['faces.enabled'] ? 'Face recognition is off globally' : undefined}>
                <Toggle label={`Face recognition in ${r.name}`} checked={r.facesEnabled} onChange={(v) => void run(() => rpc('library.setRootOptions', { id: r.id, facesEnabled: v }))} />
                Faces{s && !s['faces.enabled'] && <span className="text-faint">(off globally)</span>}
              </label>
              <span className="flex-1" />
              <Button size="sm" onClick={() => void run(() => rpc('library.rescan', { rootId: r.id }), `Rescanning “${r.name}”…`)} disabled={r.status !== 'online'}>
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
            { id: 'fullname', title: 'IMG_0001.CR3.xmp', description: 'Appends .xmp — used by darktable and digiKam; keeps RAW+JPEG pairs from sharing one sidecar.' }
          ]}
        />
      </Group>
    </>
  )
}

export function PerformancePanel() {
  const s = useSettings()
  if (!s) return null
  const cores = navigator.hardwareConcurrency || 8
  return (
    <Group title="Background processing">
      <Field label="Pause on battery" description="Thumbnails, faces and indexing wait while the Mac runs on battery power.">
        <Toggle label="Pause on battery" checked={s['perf.pauseOnBattery']} onChange={(v) => void setSetting('perf.pauseOnBattery', v)} />
      </Field>
      <Field label="Only when idle" description="Run heavy jobs only after a minute without keyboard or mouse input.">
        <Toggle label="Only when idle" checked={s['perf.onlyWhenIdle']} onChange={(v) => void setSetting('perf.onlyWhenIdle', v)} />
      </Field>
      <Field label="Worker threads" description={`Parallel decode/analysis workers. This Mac has ${cores} cores; leaving a few free keeps browsing smooth.`}>
        <WorkerSlider value={s['perf.workers']} max={Math.min(32, Math.max(cores, 4))} />
      </Field>
    </Group>
  )
}

/** Local value while dragging; the setting (which reconfigures the scheduler) is committed on release. */
function WorkerSlider({ value, max }: { value: number; max: number }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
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
