import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { getLocale, t, type MessageKey } from '@shared/i18n'
import type { MetadataGroupDTO } from '@shared/contract/photo'
import { native, onEvent, rpc } from '../lib/rpc'
import { toastError } from '../lib/report'
import { fmtBytes, fmtExposure, fmtOffset, fmtTaken } from '../lib/format'
import { thumbUrl } from '../lib/thumb'
import { setFlag, setLabel, setRating, toggleFavorite, undoAction } from '../lib/actions'
import { selectionCount, selectionDto, useApp } from '../stores/app'
import { inspectorSections } from '../features'
import type { InspectorProps } from '../features/types'
import { useSettings } from '../features/settings/useSettings'
import { Empty, FavButton, Input, LabelPicker, Row, Section, Stars, cx } from './ui'
import { placeLine } from '../lib/place'

/** Right inspector (UI_UX §4.10). Feature panels plug in via FeatureModule.inspector. */

export function usePhotoDetail(id: number | null): { detail: PhotoDetailDTO | null; refresh: () => void } {
  const [detail, setDetail] = useState<PhotoDetailDTO | null>(null)
  // Losing focus clears the detail at once; a new photo keeps the previous detail until its own arrives.
  const [prevId, setPrevId] = useState(id)
  if (id !== prevId) {
    setPrevId(id)
    if (id === null) setDetail(null)
  }
  const refresh = useCallback(() => {
    if (id === null) return
    void rpc('photo.detail', { id })
      .then(setDetail)
      // Photo removed / core restarting: show nothing rather than stale data.
      .catch(() => setDetail(null))
  }, [id])
  useEffect(() => {
    refresh()
    if (id === null) return
    const offs = [
      onEvent('photo.changed', (p) => p.ids.includes(id) && refresh()),
      onEvent('people.changed', refresh),
      onEvent('tags.changed', refresh),
      onEvent('albums.changed', refresh),
      onEvent('events.changed', refresh)
    ]
    return () => offs.forEach((o) => o())
  }, [id, refresh])
  return { detail, refresh }
}

function RatingPanel({ detail, count }: InspectorProps) {
  const names = useSettings()?.['metadata.labelNames']
  if (!detail) return null
  return (
    <Section title={count > 1 ? t('inspector.selected', { title: t('inspector.rating.multi'), count }) : t('inspector.rating.title')}>
      <div className="flex items-center gap-3">
        <Stars value={count > 1 ? 0 : detail.rating} onChange={setRating} size={16} />
        <div className="flex-1" />
        <FavButton value={count > 1 ? false : detail.fav} onChange={() => toggleFavorite()} />
      </div>
      <div className="mt-2.5 flex items-center gap-3">
        <LabelPicker value={count > 1 ? null : detail.label} onChange={setLabel} names={names} />
        <div className="flex-1" />
        <div className="flex gap-1">
          {(['pick', 'reject'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFlag(detail.flag === f && count <= 1 ? null : f)}
              className={cx(
                'h-6 rounded px-2 text-xs',
                detail.flag === f && count <= 1 ? (f === 'pick' ? 'bg-ok/30 text-fg' : 'bg-err/30 text-fg') : 'bg-elev text-muted hover:text-fg'
              )}
            >
              {f === 'pick' ? t('inspector.rating.pick') : t('inspector.rating.reject')}
            </button>
          ))}
        </div>
      </div>
    </Section>
  )
}

type TextField = 'title' | 'caption' | 'creator' | 'copyright'

/**
 * Editable text fields (META-04). One photo: shows and saves its values (empty clears). Several photos: starts empty
 * and applies what is typed to every selected photo.
 */
function useTextFields(detail: PhotoDetailDTO | null, count: number, fields: TextField[]) {
  const multi = count > 1
  const source = { key: `${detail?.id}:${multi}`, values: fields.map((f) => (multi ? '' : (detail?.[f] ?? ''))) }
  const [synced, setSynced] = useState(source)
  const [values, setValues] = useState(source.values)
  // The photo, the selection mode or the saved text changed: drop local edits and show the stored text.
  if (synced.key !== source.key || synced.values.join('\u0000') !== source.values.join('\u0000')) {
    setSynced(source)
    setValues(source.values)
  }
  const set = (i: number, v: string) => setValues(values.map((x, j) => (j === i ? v : x)))
  const save = () => {
    const sel = multi ? selectionDto() : detail && { include: [detail.id] }
    if (!sel) return
    const patch: Partial<Record<TextField, string>> = {}
    fields.forEach((f, i) => {
      if (values[i] === source.values[i]) return
      // Several photos: an empty box means "leave as is".
      if (multi && !values[i].trim()) return
      patch[f] = values[i]
    })
    if (!Object.keys(patch).length) return
    void rpc('photo.setText', { sel, ...patch })
      .then((r) => {
        if (!multi) return
        // Saved to every photo: clear those boxes (unless typed over since) so a later save does not re-apply them.
        setValues((cur) => cur.map((v, i) => (patch[fields[i]] === v ? '' : v)))
        useApp.getState().toast(r.label, 'success', { label: t('common.undo'), run: () => void undoAction() })
      })
      .catch((e: unknown) => toastError(e, 'photo.setText'))
  }
  return { values, set, save, multi }
}

function DescriptionPanel({ detail, count }: InspectorProps) {
  const tf = useTextFields(detail, count, ['title', 'caption'])
  if (!detail) return null
  const ph = (field: string) => (tf.multi ? t('inspector.forAll', { field, count }) : field)
  return (
    <Section title={tf.multi ? t('inspector.selected', { title: t('inspector.description.title'), count }) : t('inspector.description.title')}>
      <Input
        value={tf.values[0]}
        placeholder={ph(t('inspector.description.titleField'))}
        onChange={(e) => tf.set(0, e.target.value)}
        onBlur={tf.save}
        className="mb-1.5 w-full"
      />
      <textarea
        value={tf.values[1]}
        placeholder={ph(t('inspector.description.caption'))}
        onChange={(e) => tf.set(1, e.target.value)}
        onBlur={tf.save}
        rows={3}
        className="w-full resize-none rounded-md border border-line bg-bg px-2 py-1 text-[13px] outline-none focus:border-accent"
      />
      {tf.multi && <div className="mt-1 text-[11px] text-faint">{t('inspector.description.multiHint')}</div>}
    </Section>
  )
}

function FilePanel({ detail, count }: InspectorProps) {
  if (!detail || count > 1) return null
  const f = detail.file
  return (
    <Section title={t('inspector.file.title')}>
      {f && (
        <button
          className="mb-1 flex w-full items-center gap-1 truncate text-left text-accent hover:underline"
          title={f.path}
          onClick={() => void native('shell.reveal', { id: detail.id })}
        >
          <span className="truncate">{f.name}</span>
          <ExternalLink size={11} className="shrink-0" />
        </button>
      )}
      <Row
        k={t('inspector.file.format')}
        v={detail.mt === 'raw' ? t('inspector.file.formatRaw', { fmt: detail.fmt.toUpperCase() }) : detail.fmt.toUpperCase()}
      />
      <Row
        k={t('inspector.file.dimensions')}
        v={detail.w && detail.h ? t('inspector.file.dimensionsValue', { w: String(detail.w), h: String(detail.h), mp: (detail.w * detail.h) / 1e6 }) : '—'}
      />
      <Row k={t('inspector.file.size')} v={fmtBytes(f?.size)} />
      <Row k={t('inspector.file.modified')} v={f ? new Date(f.mtime).toLocaleString(getLocale()) : '—'} />
      <Row k={t('inspector.file.status')} v={detail.off ? t('inspector.file.offline') : f ? t('inspector.file.statusValue', { status: f.status }) : '—'} />
      {detail.blur !== null && <Row k={t('inspector.file.sharpness')} v={detail.blur.toFixed(0)} />}
    </Section>
  )
}

function CameraPanel({ detail, count }: InspectorProps) {
  const e = detail?.exif
  if (!detail || count > 1 || !e) return null
  return (
    <Section title={t('inspector.camera.title')}>
      <Row k={t('inspector.camera.camera')} v={[e.make, e.model].filter(Boolean).join(' ') || '—'} />
      <Row k={t('inspector.camera.lens')} v={e.lens ?? '—'} />
      {e.serial && <Row k={t('inspector.camera.serial')} v={e.serial} />}
      {e.software && <Row k={t('inspector.camera.software')} v={e.software} />}
      {e.colorSpace && (
        <Row
          k={t('inspector.camera.color')}
          v={e.bitDepth ? t('inspector.camera.bitDepth', { space: e.colorSpace, bits: String(e.bitDepth) }) : e.colorSpace}
        />
      )}
    </Section>
  )
}

function ExposurePanel({ detail, count }: InspectorProps) {
  if (!detail || count > 1) return null
  const e = detail.exif
  return (
    <Section title={t('inspector.exposure.title')}>
      <Row k={t('inspector.exposure.taken')} v={`${fmtTaken(detail.taken)}${detail.takenOffsetMin !== null ? ` (${fmtOffset(detail.takenOffsetMin)})` : ''}`} />
      {e && (
        <>
          <Row k={t('inspector.exposure.shutter')} v={fmtExposure(e.exposure)} />
          <Row k={t('inspector.exposure.aperture')} v={e.fNumber ? `ƒ/${e.fNumber}` : '—'} />
          <Row k={t('inspector.exposure.iso')} v={e.iso ?? '—'} />
          <Row
            k={t('inspector.exposure.focal')}
            v={
              e.focal
                ? e.focal35 && e.focal35 !== e.focal
                  ? t('inspector.exposure.focalEq', { focal: String(e.focal), eq: String(e.focal35) })
                  : t('inspector.exposure.focalValue', { focal: String(e.focal) })
                : '—'
            }
          />
          {e.bias !== null && (
            <Row k={t('inspector.exposure.compensation')} v={t('inspector.exposure.compensationValue', { bias: `${e.bias > 0 ? '+' : ''}${e.bias}` })} />
          )}
          <Row k={t('inspector.exposure.flash')} v={e.flash === null ? '—' : e.flash ? t('inspector.exposure.fired') : t('inspector.exposure.noFlash')} />
          {e.metering && <Row k={t('inspector.exposure.metering')} v={e.metering} />}
          {e.whiteBalance && <Row k={t('inspector.exposure.whiteBalance')} v={e.whiteBalance} />}
        </>
      )}
    </Section>
  )
}

const SOURCE_NAME: Record<string, MessageKey> = {
  exif: 'inspector.gps.sources.exif',
  xmp: 'inspector.gps.sources.xmp',
  manual: 'inspector.gps.sources.manual',
  gpx: 'inspector.gps.sources.gpx',
  inferred: 'inspector.gps.sources.inferred'
}

function GpsPanel({ detail, count }: InspectorProps) {
  const l = detail?.location
  if (!detail || count > 1 || !l) return null
  return (
    <Section title={t('inspector.gps.title')}>
      <Row k={t('inspector.gps.latitude')} v={l.lat.toFixed(6)} />
      <Row k={t('inspector.gps.longitude')} v={l.lon.toFixed(6)} />
      {l.alt !== null && <Row k={t('inspector.gps.altitude')} v={t('inspector.gps.altitudeValue', { alt: String(Math.round(l.alt)) })} />}
      <Row k={t('inspector.gps.source')} v={SOURCE_NAME[l.source] ? t(SOURCE_NAME[l.source]) : l.source} />
      {l.landmark && <Row k={t('inspector.gps.landmark')} v={l.landmark} />}
      {(l.city || l.country) && <Row k={t('inspector.gps.place')} v={placeLine({ ...l, landmark: null })} />}
    </Section>
  )
}

function IptcPanel({ detail, count }: InspectorProps) {
  const tf = useTextFields(detail, count, ['creator', 'copyright'])
  if (!detail) return null
  const e = detail.exif
  const ph = (field: string) => (tf.multi ? t('inspector.forAll', { field, count }) : field)
  return (
    <Section title={tf.multi ? t('inspector.selected', { title: t('inspector.iptc.title'), count }) : t('inspector.iptc.title')}>
      <label className="mb-1.5 flex items-center gap-2">
        <span className="w-24 shrink-0 text-muted">{t('inspector.iptc.creator')}</span>
        <Input
          value={tf.values[0]}
          placeholder={ph(t('inspector.iptc.name'))}
          onChange={(ev) => tf.set(0, ev.target.value)}
          onBlur={tf.save}
          className="min-w-0 flex-1"
        />
      </label>
      <label className="mb-1.5 flex items-center gap-2">
        <span className="w-24 shrink-0 text-muted">{t('inspector.iptc.copyright')}</span>
        <Input
          value={tf.values[1]}
          placeholder={ph(t('inspector.iptc.copyrightPlaceholder'))}
          onChange={(ev) => tf.set(1, ev.target.value)}
          onBlur={tf.save}
          className="min-w-0 flex-1"
        />
      </label>
      {!tf.multi && e && (
        <>
          {e.headline && <Row k={t('inspector.iptc.headline')} v={e.headline} />}
          {(e.iptcCity || e.iptcState || e.iptcCountry) && (
            <Row k={t('inspector.iptc.location')} v={[e.iptcCity, e.iptcState, e.iptcCountry].filter(Boolean).join(', ')} />
          )}
          {e.creator && e.creator !== detail.creator && <Row k={t('inspector.iptc.inFile')} v={e.creator} />}
        </>
      )}
    </Section>
  )
}

/** "Raw tags": every tag the file (and its sidecar) carries, grouped by ExifTool group (META-03). */
function RawTagsPanel({ detail, count }: InspectorProps) {
  const [data, setData] = useState<{ groups: MetadataGroupDTO[]; live: boolean } | null>(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [rawFor, setRawFor] = useState(detail?.id)
  if (rawFor !== detail?.id) {
    setRawFor(detail?.id)
    setData(null)
    setOpen(false)
  }
  if (!detail || count > 1) return null
  const showAll = () => {
    setOpen(true)
    void rpc('photo.metadataRaw', { id: detail.id })
      .then(setData)
      .catch((e: unknown) => toastError(e, 'inspector.metadataRaw'))
  }
  const needle = q.toLowerCase()
  const match = (k: string, v: unknown) => !needle || k.toLowerCase().includes(needle) || String(v).toLowerCase().includes(needle)
  return (
    <Section title={t('inspector.raw.title')} defaultOpen={false}>
      {!open ? (
        <button className="text-accent hover:underline" onClick={showAll}>
          {t('inspector.raw.showAll')}
        </button>
      ) : (
        <>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('inspector.raw.filter')} className="mb-2 w-full" />
          {data && !data.live && <div className="mb-1 text-[11px] text-faint">{t('inspector.raw.offline')}</div>}
          <div className="max-h-96 overflow-auto font-mono text-[11px]">
            {data?.groups.map((g) => {
              const rows = Object.entries(g.tags).filter(([k, v]) => match(k, v))
              if (!rows.length) return null
              return (
                <div key={g.group} className="mb-2">
                  <div className="sticky top-0 bg-panel py-0.5 font-sans text-[11px] font-semibold text-muted">{g.group}</div>
                  {rows.map(([k, v]) => (
                    <div key={k} className="flex gap-2 border-b border-line/50 py-0.5">
                      <span className="w-36 shrink-0 truncate text-muted" title={k}>
                        {k}
                      </span>
                      <span className="min-w-0 flex-1 break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </>
      )}
    </Section>
  )
}

/** META-03 order: File, Camera, Exposure, GPS, IPTC, XMP (metadata feature, 86), Raw tags. */
const CORE_PANELS = [
  { order: 10, Component: RatingPanel },
  { order: 30, Component: DescriptionPanel },
  { order: 81, Component: FilePanel },
  { order: 82, Component: CameraPanel },
  { order: 83, Component: ExposurePanel },
  { order: 84, Component: GpsPanel },
  { order: 85, Component: IptcPanel },
  { order: 95, Component: RawTagsPanel }
]

export function Inspector() {
  const focusId = useApp((s) => s.focusId)
  const count = useApp(selectionCount)
  const { detail, refresh } = usePhotoDetail(focusId)
  const panels = [...CORE_PANELS, ...inspectorSections()].sort((a, b) => a.order - b.order)
  if (focusId === null) return <Empty title={t('inspector.noPhoto')}>{t('inspector.noPhotoBody')}</Empty>
  return (
    <aside aria-label={t('inspector.label')} className="h-full overflow-y-auto">
      {detail && (
        <div className="flex aspect-[3/2] items-center justify-center border-b border-line bg-bg p-2">
          <img src={thumbUrl(detail.id, detail.off ? 320 : 640, detail.tv)} alt="" className="max-h-full max-w-full object-contain" draggable={false} />
        </div>
      )}
      {panels.map((p, i) => (
        <p.Component key={i} detail={detail} count={Math.max(1, count)} refresh={refresh} />
      ))}
    </aside>
  )
}
