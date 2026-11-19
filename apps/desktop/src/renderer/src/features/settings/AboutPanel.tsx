import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/native'
import { native } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { Button, cx } from '../../components/ui'
import { ExternalLink, Group } from './parts'
import { t, type MessageKey } from '@shared/i18n'

/** Settings › About: version, runtime details, acknowledgements and third-party notices. */

const ACKS: { name: string; note: MessageKey; href: string }[] = [
  { name: 'OpenStreetMap', note: 'settings.about.ackNotes.osm', href: 'https://www.openstreetmap.org/copyright' },
  { name: 'OpenFreeMap', note: 'settings.about.ackNotes.openfreemap', href: 'https://openfreemap.org' },
  { name: 'GeoNames', note: 'settings.about.ackNotes.geonames', href: 'https://www.geonames.org' },
  {
    name: 'Terrain Tiles',
    note: 'settings.about.ackNotes.terrain',
    href: 'https://registry.opendata.aws/terrain-tiles/'
  },
  {
    name: 'Sentinel-2 cloudless by EOX',
    note: 'settings.about.ackNotes.eox',
    href: 'https://s2maps.eu'
  },
  {
    name: 'YuNet (OpenCV Zoo)',
    note: 'settings.about.ackNotes.yunet',
    href: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet'
  },
  { name: 'SFace (OpenCV Zoo)', note: 'settings.about.ackNotes.sface', href: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface' },
  {
    name: 'AuraFace-v1 by fal',
    note: 'settings.about.ackNotes.auraface',
    href: 'https://huggingface.co/fal/AuraFace-v1'
  },
  { name: 'SigLIP 2 by Google', note: 'settings.about.ackNotes.siglip', href: 'https://huggingface.co/google/siglip2-base-patch16-224' },
  { name: 'Florence-2 by Microsoft', note: 'settings.about.ackNotes.florence', href: 'https://huggingface.co/microsoft/Florence-2-base-ft' },
  { name: 'ONNX Runtime', note: 'settings.about.ackNotes.onnx', href: 'https://onnxruntime.ai' },
  {
    name: 'libvips via sharp',
    note: 'settings.about.ackNotes.vips',
    href: 'https://sharp.pixelplumbing.com'
  },
  { name: 'ExifTool by Phil Harvey', note: 'settings.about.ackNotes.exiftool', href: 'https://exiftool.org' },
  { name: 'Electron / Chromium / Node.js', note: 'settings.about.ackNotes.electron', href: 'https://www.electronjs.org' },
  { name: 'MapLibre GL JS', note: 'settings.about.ackNotes.maplibre', href: 'https://maplibre.org' },
  { name: 'SQLite & better-sqlite3', note: 'settings.about.ackNotes.sqlite', href: 'https://www.sqlite.org' },
  { name: 'React, Zustand, TanStack Virtual, Tailwind CSS, zod, Lucide', note: 'settings.about.ackNotes.ui', href: 'https://react.dev' }
]

export function AboutPanel() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => void native('app.info', {}).then(setInfo).catch(logged('app.info')), [])
  return (
    <>
      <div className="mb-6 flex items-center gap-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-[22px] font-bold text-white">CK</div>
        <div>
          <div className="text-[17px] font-semibold">{t('settings.about.appName')}</div>
          <div className="text-[12px] text-muted">{t('settings.about.tagline')}</div>
          {info && (
            <div className="mt-0.5 flex items-center gap-3 text-[12px] text-muted tabular">
              {t('settings.about.version', { version: info.version })}
              {info.update && (
                <Button
                  size="sm"
                  disabled={!!info.update.disabled}
                  title={info.update.disabled ?? t('settings.about.installTitle')}
                  onClick={() => void native('update.installFromFile', {}).catch(logged('update.installFromFile'))}
                >
                  {t('settings.about.install')}
                </Button>
              )}
            </div>
          )}
          {info?.update?.disabled && <div className="mt-1 max-w-[420px] text-[11px] text-faint">{info.update.disabled}</div>}
        </div>
      </div>
      {info && (
        <Group title={t('settings.about.system')}>
          {(
            [
              ['settings.about.electron', info.electron],
              ['settings.about.chromium', info.chrome],
              ['settings.about.node', info.node],
              ['settings.about.platform', `${info.platform} ${info.arch}`],
              ['settings.about.network', t(info.offline ? 'settings.about.offline' : 'settings.about.online')],
              ['settings.about.dataFolder', info.userData]
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex gap-4 px-4 py-1.5 text-[12px]">
              <span className="w-28 shrink-0 text-muted">{t(k)}</span>
              <span className={cx('min-w-0 flex-1 truncate tabular', k === 'settings.about.dataFolder' && 'select-text')} title={v}>
                {v}
              </span>
            </div>
          ))}
        </Group>
      )}
      <Group title={t('settings.about.acks')}>
        {ACKS.map((a) => (
          <div key={a.name} className="px-4 py-2 text-[12px]">
            <ExternalLink href={a.href}>{a.name}</ExternalLink>
            <div className="text-muted">{t(a.note)}</div>
          </div>
        ))}
        <div className="px-4 py-2 text-[11px] leading-[1.5] text-faint">{t('settings.about.lgpl')}</div>
      </Group>
    </>
  )
}
