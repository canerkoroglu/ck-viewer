import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/native'
import { native } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { Button, cx } from '../../components/ui'
import { ExternalLink, Group } from './parts'

/** Settings › About: version, runtime details, acknowledgements and third-party notices. */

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
  useEffect(() => void native('app.info', {}).then(setInfo).catch(logged('app.info')), [])
  return (
    <>
      <div className="mb-6 flex items-center gap-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-[22px] font-bold text-white">CK</div>
        <div>
          <div className="text-[17px] font-semibold">CK Viewer</div>
          <div className="text-[12px] text-muted">Fast, private, offline-first photo manager</div>
          {info && (
            <div className="mt-0.5 flex items-center gap-3 text-[12px] text-muted tabular">
              Version {info.version}
              {info.update && (
                <Button
                  size="sm"
                  disabled={!!info.update.disabled}
                  title={info.update.disabled ?? 'Install a CK Viewer .dmg or .zip you downloaded'}
                  onClick={() => void native('update.installFromFile', {}).catch(logged('update.installFromFile'))}
                >
                  Install Update from File…
                </Button>
              )}
            </div>
          )}
          {info?.update?.disabled && <div className="mt-1 max-w-[420px] text-[11px] text-faint">{info.update.disabled}</div>}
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
