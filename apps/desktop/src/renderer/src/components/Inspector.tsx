import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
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
    <Section title={count > 1 ? `Rating · ${count} selected` : 'Rating & Labels'}>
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
              {f === 'pick' ? 'Pick' : 'Reject'}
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
      .then((r) => multi && useApp.getState().toast(r.label, 'success', { label: 'Undo', run: () => void undoAction() }))
      .catch((e: unknown) => toastError(e, 'photo.setText'))
  }
  return { values, set, save, multi }
}

function DescriptionPanel({ detail, count }: InspectorProps) {
  const t = useTextFields(detail, count, ['title', 'caption'])
  if (!detail) return null
  const hint = t.multi ? ` for all ${count} photos` : ''
  return (
    <Section title={t.multi ? `Description · ${count} selected` : 'Description'}>
      <Input value={t.values[0]} placeholder={`Title${hint}`} onChange={(e) => t.set(0, e.target.value)} onBlur={t.save} className="mb-1.5 w-full" />
      <textarea
        value={t.values[1]}
        placeholder={`Caption${hint}`}
        onChange={(e) => t.set(1, e.target.value)}
        onBlur={t.save}
        rows={3}
        className="w-full resize-none rounded-md border border-line bg-bg px-2 py-1 text-[13px] outline-none focus:border-accent"
      />
      {t.multi && <div className="mt-1 text-[11px] text-faint">Typed text replaces the field on every selected photo; empty fields stay unchanged.</div>}
    </Section>
  )
}

function FilePanel({ detail, count }: InspectorProps) {
  if (!detail || count > 1) return null
  const f = detail.file
  return (
    <Section title="File">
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
      <Row k="Format" v={`${detail.fmt.toUpperCase()}${detail.mt === 'raw' ? ' (RAW)' : ''}`} />
      <Row k="Dimensions" v={detail.w && detail.h ? `${detail.w} × ${detail.h} (${((detail.w * detail.h) / 1e6).toFixed(1)} MP)` : '—'} />
      <Row k="Size" v={fmtBytes(f?.size)} />
      <Row k="Modified" v={f ? new Date(f.mtime).toLocaleString() : '—'} />
      <Row k="Status" v={detail.off ? 'Offline / missing' : (f?.status ?? '—')} />
      {detail.blur !== null && <Row k="Sharpness" v={detail.blur.toFixed(0)} />}
    </Section>
  )
}

function CameraPanel({ detail, count }: InspectorProps) {
  const e = detail?.exif
  if (!detail || count > 1 || !e) return null
  return (
    <Section title="Camera">
      <Row k="Camera" v={[e.make, e.model].filter(Boolean).join(' ') || '—'} />
      <Row k="Lens" v={e.lens ?? '—'} />
      {e.serial && <Row k="Serial" v={e.serial} />}
      {e.software && <Row k="Software" v={e.software} />}
      {e.colorSpace && <Row k="Color" v={`${e.colorSpace}${e.bitDepth ? ` · ${e.bitDepth}-bit` : ''}`} />}
    </Section>
  )
}

function ExposurePanel({ detail, count }: InspectorProps) {
  if (!detail || count > 1) return null
  const e = detail.exif
  return (
    <Section title="Exposure">
      <Row k="Taken" v={`${fmtTaken(detail.taken)}${detail.takenOffsetMin !== null ? ` (${fmtOffset(detail.takenOffsetMin)})` : ''}`} />
      {e && (
        <>
          <Row k="Shutter" v={fmtExposure(e.exposure)} />
          <Row k="Aperture" v={e.fNumber ? `ƒ/${e.fNumber}` : '—'} />
          <Row k="ISO" v={e.iso ?? '—'} />
          <Row k="Focal length" v={e.focal ? `${e.focal} mm${e.focal35 && e.focal35 !== e.focal ? ` (${e.focal35} mm eq.)` : ''}` : '—'} />
          {e.bias !== null && <Row k="Compensation" v={`${e.bias > 0 ? '+' : ''}${e.bias} EV`} />}
          <Row k="Flash" v={e.flash === null ? '—' : e.flash ? 'Fired' : 'No flash'} />
          {e.metering && <Row k="Metering" v={e.metering} />}
          {e.whiteBalance && <Row k="White balance" v={e.whiteBalance} />}
        </>
      )}
    </Section>
  )
}

const SOURCE_NAME: Record<string, string> = { exif: 'Camera', xmp: 'XMP', manual: 'Set by you', gpx: 'GPX track', inferred: 'Estimated' }

function GpsPanel({ detail, count }: InspectorProps) {
  const l = detail?.location
  if (!detail || count > 1 || !l) return null
  return (
    <Section title="GPS">
      <Row k="Latitude" v={l.lat.toFixed(6)} />
      <Row k="Longitude" v={l.lon.toFixed(6)} />
      {l.alt !== null && <Row k="Altitude" v={`${Math.round(l.alt)} m`} />}
      <Row k="Source" v={SOURCE_NAME[l.source] ?? l.source} />
      {(l.city || l.country) && <Row k="Place" v={[l.city, l.admin1, l.country].filter(Boolean).join(', ')} />}
    </Section>
  )
}

function IptcPanel({ detail, count }: InspectorProps) {
  const t = useTextFields(detail, count, ['creator', 'copyright'])
  if (!detail) return null
  const e = detail.exif
  const hint = t.multi ? ` for all ${count} photos` : ''
  return (
    <Section title={t.multi ? `IPTC · ${count} selected` : 'IPTC'}>
      <label className="mb-1.5 flex items-center gap-2">
        <span className="w-24 shrink-0 text-muted">Creator</span>
        <Input value={t.values[0]} placeholder={`Name${hint}`} onChange={(ev) => t.set(0, ev.target.value)} onBlur={t.save} className="min-w-0 flex-1" />
      </label>
      <label className="mb-1.5 flex items-center gap-2">
        <span className="w-24 shrink-0 text-muted">Copyright</span>
        <Input value={t.values[1]} placeholder={`© Year Name${hint}`} onChange={(ev) => t.set(1, ev.target.value)} onBlur={t.save} className="min-w-0 flex-1" />
      </label>
      {!t.multi && e && (
        <>
          {e.headline && <Row k="Headline" v={e.headline} />}
          {(e.iptcCity || e.iptcState || e.iptcCountry) && <Row k="Location" v={[e.iptcCity, e.iptcState, e.iptcCountry].filter(Boolean).join(', ')} />}
          {e.creator && e.creator !== detail.creator && <Row k="In file" v={e.creator} />}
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
    <Section title="Raw Tags" defaultOpen={false}>
      {!open ? (
        <button className="text-accent hover:underline" onClick={showAll}>
          Show all fields
        </button>
      ) : (
        <>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter fields" className="mb-2 w-full" />
          {data && !data.live && <div className="mb-1 text-[11px] text-faint">File offline: showing the copy from the last read.</div>}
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
  if (focusId === null) return <Empty title="No photo selected">Select a photo to see its details.</Empty>
  return (
    <aside aria-label="Inspector" className="h-full overflow-y-auto">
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
