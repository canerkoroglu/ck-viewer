import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { native, onEvent, rpc } from '../lib/rpc'
import { toastError } from '../lib/report'
import { fmtBytes, fmtExposure, fmtTaken } from '../lib/format'
import { thumbUrl } from '../lib/thumb'
import { setFlag, setLabel, setRating, toggleFavorite } from '../lib/actions'
import { selectionCount, useApp } from '../stores/app'
import { inspectorSections } from '../features'
import type { InspectorProps } from '../features/types'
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
  if (!detail) return null
  return (
    <Section title={count > 1 ? `Rating · ${count} selected` : 'Rating & Labels'}>
      <div className="flex items-center gap-3">
        <Stars value={count > 1 ? 0 : detail.rating} onChange={setRating} size={16} />
        <div className="flex-1" />
        <FavButton value={count > 1 ? false : detail.fav} onChange={() => toggleFavorite()} />
      </div>
      <div className="mt-2.5 flex items-center gap-3">
        <LabelPicker value={count > 1 ? null : detail.label} onChange={setLabel} />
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

function DescriptionPanel({ detail, count }: InspectorProps) {
  const source = { id: detail?.id, title: detail?.title ?? '', caption: detail?.caption ?? '' }
  const [synced, setSynced] = useState(source)
  const [title, setTitle] = useState(source.title)
  const [caption, setCaption] = useState(source.caption)
  // The photo (or its saved text) changed: drop local edits and show the stored text.
  if (synced.id !== source.id || synced.title !== source.title || synced.caption !== source.caption) {
    setSynced(source)
    setTitle(source.title)
    setCaption(source.caption)
  }
  if (!detail || count > 1) return null
  const save = () => {
    if (title !== (detail.title ?? '') || caption !== (detail.caption ?? ''))
      void rpc('photo.setText', { id: detail.id, title, caption }).catch((e: unknown) => toastError(e, 'photo.setText'))
  }
  return (
    <Section title="Description">
      <Input value={title} placeholder="Title" onChange={(e) => setTitle(e.target.value)} onBlur={save} className="mb-1.5 w-full" />
      <textarea
        value={caption}
        placeholder="Caption"
        onChange={(e) => setCaption(e.target.value)}
        onBlur={save}
        rows={3}
        className="w-full resize-none rounded-md border border-line bg-bg px-2 py-1 text-[13px] outline-none focus:border-accent"
      />
    </Section>
  )
}

function CameraPanel({ detail, count }: InspectorProps) {
  const e = detail?.exif
  if (!detail || count > 1) return null
  return (
    <Section title="Camera & Exposure">
      <Row k="Taken" v={fmtTaken(detail.taken)} />
      {e && (
        <>
          <Row k="Camera" v={[e.make, e.model].filter(Boolean).join(' ') || '—'} />
          <Row k="Lens" v={e.lens ?? '—'} />
          <Row
            k="Exposure"
            v={[e.fNumber && `ƒ/${e.fNumber}`, fmtExposure(e.exposure), e.iso && `ISO ${e.iso}`].filter((x) => x && x !== '—').join('  ') || '—'}
          />
          <Row k="Focal length" v={e.focal ? `${e.focal} mm${e.focal35 && e.focal35 !== e.focal ? ` (${e.focal35} mm eq.)` : ''}` : '—'} />
          <Row k="Flash" v={e.flash === null ? '—' : e.flash ? 'Fired' : 'No flash'} />
          {e.creator && <Row k="Creator" v={e.creator} />}
          {e.copyright && <Row k="Copyright" v={e.copyright} />}
        </>
      )}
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
      <Row k="XMP sidecar" v={detail.xmpState === 'none' ? 'None' : detail.xmpState === 'pending' ? 'Pending sync' : 'In sync'} />
      {detail.blur !== null && <Row k="Sharpness" v={detail.blur.toFixed(0)} />}
    </Section>
  )
}

function AllMetadata({ detail, count }: InspectorProps) {
  const [raw, setRaw] = useState<Record<string, unknown> | null>(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [rawFor, setRawFor] = useState(detail?.id)
  if (rawFor !== detail?.id) {
    setRawFor(detail?.id)
    setRaw(null)
  }
  if (!detail || count > 1) return null
  const showAll = () => {
    setOpen(true)
    void rpc('photo.metadataRaw', { id: detail.id })
      .then(setRaw)
      .catch((e: unknown) => toastError(e, 'inspector.metadataRaw'))
  }
  return (
    <Section title="All Metadata" defaultOpen={false}>
      {!open ? (
        <button className="text-accent hover:underline" onClick={showAll}>
          Show all fields
        </button>
      ) : (
        <>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter fields" className="mb-2 w-full" />
          <div className="max-h-80 overflow-auto font-mono text-[11px]">
            {raw &&
              Object.entries(raw)
                .filter(([k, v]) => !q || k.toLowerCase().includes(q.toLowerCase()) || String(v).toLowerCase().includes(q.toLowerCase()))
                .map(([k, v]) => (
                  <div key={k} className="flex gap-2 border-b border-line/50 py-0.5">
                    <span className="w-36 shrink-0 truncate text-muted" title={k}>
                      {k}
                    </span>
                    <span className="min-w-0 flex-1 break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                  </div>
                ))}
          </div>
        </>
      )}
    </Section>
  )
}

const CORE_PANELS = [
  { order: 10, Component: RatingPanel },
  { order: 30, Component: DescriptionPanel },
  { order: 70, Component: CameraPanel },
  { order: 80, Component: FilePanel },
  { order: 95, Component: AllMetadata }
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
