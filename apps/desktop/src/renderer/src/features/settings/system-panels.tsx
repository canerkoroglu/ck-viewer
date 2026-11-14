import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Pause, Play, RefreshCw, RotateCw, ShieldCheck, Trash2 } from 'lucide-react'
import { z } from 'zod'
import type { AppInfo } from '@shared/native'
import type { FailedItemDTO } from '@shared/contract'
import type { ModelStatusDTO } from '@shared/contract/ai'
import { errMessage, native, onEvent, rpc } from '../../lib/rpc'
import { fmtBytes, fmtCount, fmtEta } from '../../lib/format'
import { useApp } from '../../stores/app'
import { Button, IconButton, Progress, Toggle, cx } from '../../components/ui'
import { Badge, ExternalLink, Field, Group } from './parts'
import { setSetting, useSettings } from './useSettings'

/** Built-in settings panels: Privacy, AI Models, Maintenance, About. */

const toast = (m: string, kind: 'info' | 'error' | 'success' = 'info') => useApp.getState().toast(m, kind)

const EgressSchema = z.object({ t: z.string(), host: z.string(), purpose: z.string(), bytes: z.number(), status: z.string() })
type Egress = z.infer<typeof EgressSchema>

export function PrivacyPanel() {
  const s = useSettings()
  const [log, setLog] = useState<Egress[] | null>(null)
  const [showAll, setShowAll] = useState(false)
  const load = useCallback(
    () =>
      void native('app.egressLog', { limit: 2000 })
        .then((rows) =>
          setLog(
            rows.flatMap((r) => {
              const p = EgressSchema.safeParse(r)
              return p.success ? [p.data] : []
            })
          )
        )
        .catch(() => setLog([])),
    []
  )
  useEffect(load, [load])

  const summary = useMemo(() => {
    const m = new Map<string, { host: string; purpose: string; n: number; bytes: number; last: string }>()
    for (const r of log ?? []) {
      const k = `${r.host}\u0000${r.purpose}`
      const e = m.get(k) ?? { host: r.host, purpose: r.purpose, n: 0, bytes: 0, last: r.t }
      e.n++
      e.bytes += r.bytes
      if (r.t > e.last) e.last = r.t
      m.set(k, e)
    }
    return [...m.values()].sort((a, b) => b.last.localeCompare(a.last))
  }, [log])

  return (
    <>
      <Group title="Network">
        <Field
          label="Offline mode"
          description="Block every network request: map tiles come only from the local cache, model downloads and online services are disabled. Browsing, search, faces and duplicates keep working."
        >
          <Toggle label="Offline mode" checked={s?.['privacy.offline'] ?? false} disabled={!s} onChange={(v) => void setSetting('privacy.offline', v)} />
        </Field>
      </Group>
      <Group title="What never leaves this Mac">
        <div className="flex gap-3 px-4 py-3 text-[12px] leading-[1.55] text-muted">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-ok" />
          <ul className="list-disc space-y-0.5 pl-4">
            <li>Your photos, videos, thumbnails and previews.</li>
            <li>Face crops, face embeddings and people names (embeddings can be encrypted at rest with a key in the macOS Keychain).</li>
            <li>Image embeddings for semantic search, ratings, tags, albums and all catalog data.</li>
            <li>File names, folder paths and GPS coordinates — place names are resolved with the bundled offline GeoNames database.</li>
          </ul>
        </div>
        <div className="px-4 py-3 text-[12px] leading-[1.55] text-muted">
          The only network traffic is map tiles you look at (OpenFreeMap, OpenStreetMap, terrain and imagery tiles, cached for 30 days), model files you choose
          to download, and AI providers you configure yourself. Each request is listed below. There is no telemetry, analytics or account.
        </div>
      </Group>
      <Group
        title="Network activity log"
        right={
          <IconButton label="Refresh log" onClick={load}>
            <RefreshCw size={13} />
          </IconButton>
        }
      >
        {log && !log.length && <Field label="No network requests recorded" description="Nothing has been sent from this Mac." />}
        {summary.length > 0 && (
          <table className="w-full text-[12px]">
            <thead className="text-left text-[11px] text-muted">
              <tr className="border-b border-line">
                <th className="px-4 py-1.5 font-medium">Host</th>
                <th className="px-2 py-1.5 font-medium">Purpose</th>
                <th className="px-2 py-1.5 text-right font-medium">Requests</th>
                <th className="px-2 py-1.5 text-right font-medium">Received</th>
                <th className="px-4 py-1.5 text-right font-medium">Last</th>
              </tr>
            </thead>
            <tbody className="tabular">
              {summary.map((r) => (
                <tr key={`${r.host}-${r.purpose}`} className="border-b border-line/50 last:border-0">
                  <td className="px-4 py-1.5">{r.host}</td>
                  <td className="px-2 py-1.5 text-muted">{r.purpose}</td>
                  <td className="px-2 py-1.5 text-right">{fmtCount(r.n)}</td>
                  <td className="px-2 py-1.5 text-right">{fmtBytes(r.bytes)}</td>
                  <td className="px-4 py-1.5 text-right text-muted">{new Date(r.last).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {log && log.length > 0 && (
          <div className="px-4 py-2">
            <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}>
              {showAll ? 'Hide individual requests' : `Show last ${Math.min(log.length, 300)} requests`}
            </Button>
            {showAll && (
              <div className="mt-1 max-h-72 overflow-auto font-mono text-[11px] text-muted">
                {log.slice(0, 300).map((r, i) => (
                  <div key={i} className="flex gap-3 py-px">
                    <span className="w-40 shrink-0">{new Date(r.t).toLocaleString()}</span>
                    <span className="w-10 shrink-0">{r.status}</span>
                    <span className="min-w-0 flex-1 truncate">
                      {r.host} · {r.purpose}
                    </span>
                    <span className="w-16 shrink-0 text-right">{fmtBytes(r.bytes)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Group>
    </>
  )
}

const TASK_LABEL: Record<ModelStatusDTO['task'], string> = {
  face_detect: 'Face detection',
  face_embed: 'Face recognition',
  image_text_embed: 'Semantic search'
}

export function ModelsPanel() {
  const s = useSettings()
  const [models, setModels] = useState<ModelStatusDTO[] | null>(null)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const load = useCallback(
    () =>
      void rpc('ai.models.list', {})
        .then(setModels)
        .catch(() => setModels([])),
    []
  )
  useEffect(() => {
    load()
    const offs = [
      onEvent('ai.models.changed', () => {
        setProgress({})
        load()
      }),
      onEvent('ai.models.progress', ({ id, done, total }) => setProgress((p) => ({ ...p, [id]: total ? done / total : 0 })))
    ]
    return () => offs.forEach((o) => o())
  }, [load])

  const install = async (m: ModelStatusDTO) => {
    try {
      setProgress((p) => ({ ...p, [m.id]: 0 }))
      await rpc('ai.models.install', { id: m.id })
      load()
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }
  const remove = async (m: ModelStatusDTO) => {
    const c = await native('dialog.confirm', {
      message: `Remove ${m.name}?`,
      detail: `Frees ${fmtBytes(m.bytes)}. Features that use it fall back to the bundled models or turn off until it is installed again.`,
      buttons: ['Remove', 'Cancel'],
      destructive: true
    })
    if (c !== 0) return
    try {
      await rpc('ai.models.remove', { id: m.id })
      load()
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }

  const offline = s?.['privacy.offline'] ?? false
  return (
    <>
      <div className="mb-4 text-[12px] leading-[1.5] text-muted">
        All models run on this Mac (Core ML / CPU via ONNX Runtime). Only open-source models licensed for commercial use are offered. Downloads go through the
        network gateway and are listed in Privacy → Network activity.
      </div>
      <Group title="Models">
        {!models && <Field label="Loading…" />}
        {models?.map((m) => {
          const p = progress[m.id] ?? m.progress
          const busy = m.installing || (p !== null && p !== undefined && !m.installed)
          return (
            <div key={m.id} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{m.name}</span>
                <Badge tone="muted">{TASK_LABEL[m.task]}</Badge>
                <Badge tone={m.distribution === 'bundled' ? 'accent' : 'muted'}>{m.distribution === 'bundled' ? 'Bundled' : 'Download'}</Badge>
                {m.installed && <Badge tone="ok">Installed</Badge>}
                <span className="flex-1" />
                <span className="text-[12px] text-muted tabular">{fmtBytes(m.bytes)}</span>
                {!m.installed && !busy && (
                  <Button size="sm" variant="primary" onClick={() => void install(m)} disabled={offline} title={offline ? 'Offline mode is on' : undefined}>
                    <Download size={12} /> Install
                  </Button>
                )}
                {m.installed && m.distribution !== 'bundled' && (
                  <Button size="sm" variant="ghost" onClick={() => void remove(m)}>
                    <Trash2 size={12} /> Remove
                  </Button>
                )}
              </div>
              <div className="mt-1 text-[12px] leading-[1.45] text-muted">{m.description}</div>
              <div className="mt-1 text-[11px] text-faint">
                License: <ExternalLink href={m.licenseUrl}>{m.license}</ExternalLink>
              </div>
              {busy && (
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex-1">
                    <Progress value={p ?? 0} />
                  </div>
                  <span className="w-10 text-right text-[11px] text-muted tabular">{Math.round((p ?? 0) * 100)}%</span>
                </div>
              )}
            </div>
          )
        })}
      </Group>
    </>
  )
}

export function MaintenancePanel() {
  const jobs = useApp((s) => s.jobs)
  const [failed, setFailed] = useState<FailedItemDTO[]>([])
  const [missing, setMissing] = useState<number | null>(null)
  const loadFailed = useCallback(
    () =>
      void rpc('jobs.failed', { limit: 200 })
        .then(setFailed)
        .catch(() => setFailed([])),
    []
  )
  const loadCounts = useCallback(
    () =>
      void rpc('library.counts', {})
        .then((c) => setMissing(c.missing ?? 0))
        .catch(() => undefined),
    []
  )
  useEffect(() => {
    loadCounts()
    void rpc('jobs.list', {})
      .then((j) => useApp.getState().set('jobs', j))
      .catch(() => undefined)
    return onEvent('library.changed', loadCounts)
  }, [loadCounts])
  // Reload the failure list when the failed counters move, not on every progress tick.
  const failedTotal = jobs.reduce((a, j) => a + j.failed, 0)
  useEffect(loadFailed, [failedTotal, loadFailed])

  const retry = async () => {
    try {
      const n = await rpc('jobs.retryFailed', {})
      toast(n ? `Retrying ${fmtCount(n)} items` : 'Nothing to retry', 'success')
      loadFailed()
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }
  const purge = async () => {
    if (!missing) return
    const c = await native('dialog.confirm', {
      message: `Remove ${fmtCount(missing)} missing photos from the catalog?`,
      detail:
        'These files no longer exist at their recorded location. Their ratings, tags, faces and album memberships are removed. Photos on disconnected drives are not affected.',
      buttons: ['Remove from Catalog', 'Cancel'],
      destructive: true
    })
    if (c !== 0) return
    try {
      const r = await rpc('library.purgeMissing', {})
      toast(`Removed ${fmtCount(r.removed)} missing photos`, 'success')
      loadCounts()
    } catch (e) {
      toast(errMessage(e), 'error')
    }
  }

  const pausedAll = jobs.length > 0 && jobs.every((j) => j.state === 'paused')
  return (
    <>
      <Group
        title="Background jobs"
        right={
          jobs.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => void rpc(pausedAll ? 'jobs.resume' : 'jobs.pause', {})}>
              {pausedAll ? <Play size={12} /> : <Pause size={12} />} {pausedAll ? 'Resume all' : 'Pause all'}
            </Button>
          )
        }
      >
        {!jobs.length && <Field label="All caught up" description="New and changed photos are processed automatically." />}
        {jobs.map((j) => (
          <div key={j.kind} className="px-4 py-2.5">
            <div className="mb-1 flex items-center gap-2 text-[12px]">
              <span className="flex-1">{j.label}</span>
              <Badge tone={j.state === 'running' ? 'accent' : 'muted'}>{j.state}</Badge>
              <span className="w-40 text-right text-muted tabular">
                {fmtCount(j.done)} / {fmtCount(j.total)}
                {j.rate > 0 && ` · ${fmtEta(j.etaSec)}`}
              </span>
              <IconButton
                label={j.state === 'paused' ? `Resume ${j.label}` : `Pause ${j.label}`}
                className="h-6 w-6"
                onClick={() => void rpc(j.state === 'paused' ? 'jobs.resume' : 'jobs.pause', { kind: j.kind })}
              >
                {j.state === 'paused' ? <Play size={11} /> : <Pause size={11} />}
              </IconButton>
            </div>
            <Progress value={j.total ? j.done / j.total : 0} />
            {j.failed > 0 && <div className="mt-0.5 text-[11px] text-err">{fmtCount(j.failed)} failed</div>}
          </div>
        ))}
      </Group>
      <Group
        title="Failed items"
        right={
          <Button size="sm" variant="ghost" onClick={() => void retry()} disabled={!failed.length}>
            <RotateCw size={12} /> Retry failed
          </Button>
        }
      >
        {!failed.length && <Field label="No failures" />}
        {failed.length > 0 && (
          <div className="max-h-64 overflow-auto py-1 text-[12px]">
            {failed.map((f) => (
              <div key={`${f.task}-${f.photoId}`} className="flex gap-3 px-4 py-0.5">
                <span className="w-20 shrink-0 text-muted">{f.task}</span>
                <span className="w-48 shrink-0 truncate" title={f.name}>
                  {f.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-err" title={f.error ?? ''}>
                  {f.error}
                </span>
                <span className="shrink-0 text-faint tabular">×{f.attempts}</span>
              </div>
            ))}
          </div>
        )}
      </Group>
      <Group title="Catalog">
        <Field
          label="Purge missing files"
          description={missing === null ? 'Counting…' : missing ? `${fmtCount(missing)} photos point to files that no longer exist.` : 'No missing files.'}
        >
          <Button size="sm" variant="danger" onClick={() => void purge()} disabled={!missing}>
            Purge…
          </Button>
        </Field>
      </Group>
    </>
  )
}

const ACKS: { name: string; note: string; href: string }[] = [
  { name: 'OpenStreetMap', note: '© OpenStreetMap contributors — map data (ODbL 1.0)', href: 'https://www.openstreetmap.org/copyright' },
  { name: 'OpenFreeMap', note: 'Vector tiles and styles (MIT; data © OpenStreetMap contributors)', href: 'https://openfreemap.org' },
  { name: 'GeoNames', note: 'Contains data from GeoNames (geonames.org), CC BY 4.0 — offline place names', href: 'https://www.geonames.org' },
  {
    name: 'Terrain Tiles',
    note: 'Elevation (Terrarium) via AWS Open Data — SRTM, GMTED, ETOPO1 and others',
    href: 'https://registry.opendata.aws/terrain-tiles/'
  },
  {
    name: 'Sentinel-2 cloudless by EOX',
    note: 'Satellite imagery: Sentinel-2 cloudless 2016 (s2maps.eu) by EOX IT Services GmbH, contains modified Copernicus Sentinel data 2016 — CC BY 4.0',
    href: 'https://s2maps.eu'
  },
  {
    name: 'YuNet (OpenCV Zoo)',
    note: 'Face detection — MIT, © 2020 Shiqi Yu',
    href: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet'
  },
  { name: 'SFace (OpenCV Zoo)', note: 'Face recognition — Apache-2.0', href: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface' },
  {
    name: 'AuraFace-v1 by fal',
    note: 'High-accuracy face recognition (when installed) — Apache-2.0; cites ArcFace',
    href: 'https://huggingface.co/fal/AuraFace-v1'
  },
  { name: 'SigLIP 2 by Google', note: 'Semantic search (when installed) — Apache-2.0', href: 'https://huggingface.co/google/siglip2-base-patch16-224' },
  { name: 'ONNX Runtime', note: 'On-device inference — MIT', href: 'https://onnxruntime.ai' },
  {
    name: 'libvips via sharp',
    note: 'Image processing — Apache-2.0 (sharp), LGPL-3.0-or-later (libvips, dynamically linked)',
    href: 'https://sharp.pixelplumbing.com'
  },
  { name: 'ExifTool by Phil Harvey', note: 'Metadata — Artistic License, run unmodified as a separate process', href: 'https://exiftool.org' },
  { name: 'Electron / Chromium / Node.js', note: 'Application runtime — MIT and Chromium’s bundled licenses', href: 'https://www.electronjs.org' },
  { name: 'MapLibre GL JS', note: 'Map rendering — BSD-3-Clause', href: 'https://maplibre.org' },
  { name: 'SQLite & better-sqlite3', note: 'Catalog database — public domain / MIT', href: 'https://www.sqlite.org' },
  { name: 'React, Zustand, TanStack Virtual, Tailwind CSS, zod, Lucide', note: 'User interface — MIT / ISC', href: 'https://react.dev' }
]

export function AboutPanel() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(
    () =>
      void native('app.info', {})
        .then(setInfo)
        .catch(() => undefined),
    []
  )
  return (
    <>
      <div className="mb-6 flex items-center gap-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-[22px] font-bold text-white">CK</div>
        <div>
          <div className="text-[17px] font-semibold">CK Viewer</div>
          <div className="text-[12px] text-muted">Fast, private, offline-first photo manager</div>
          {info && <div className="mt-0.5 text-[12px] text-muted tabular">Version {info.version}</div>}
        </div>
      </div>
      {info && (
        <Group title="System">
          {(
            [
              ['Electron', info.electron],
              ['Chromium', info.chrome],
              ['Node.js', info.node],
              ['Platform', `${info.platform} ${info.arch}`],
              ['Network', info.offline ? 'Offline mode' : 'Online (gateway)'],
              ['Data folder', info.userData]
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex gap-4 px-4 py-1.5 text-[12px]">
              <span className="w-28 shrink-0 text-muted">{k}</span>
              <span className={cx('min-w-0 flex-1 truncate tabular', k === 'Data folder' && 'select-text')} title={v}>
                {v}
              </span>
            </div>
          ))}
        </Group>
      )}
      <Group title="Acknowledgements & third-party notices">
        {ACKS.map((a) => (
          <div key={a.name} className="px-4 py-2 text-[12px]">
            <ExternalLink href={a.href}>{a.name}</ExternalLink>
            <div className="text-muted">{a.note}</div>
          </div>
        ))}
        <div className="px-4 py-2 text-[11px] leading-[1.5] text-faint">
          LGPL components (libvips and its dependencies) are shipped as separate, replaceable shared libraries; source is available from the corresponding
          upstream release tags. The complete generated THIRD_PARTY_NOTICES file ships inside the application bundle.
        </div>
      </Group>
    </>
  )
}
