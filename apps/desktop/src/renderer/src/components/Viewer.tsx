import { useCallback, useEffect, useRef, useState, type ComponentType, type WheelEvent, type MouseEvent } from 'react'
import { ChevronLeft, ChevronRight, Info, X } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { tiles, useTilesVersion } from '../lib/tiles'
import { originalUrl, previewUrl, thumbUrl } from '../lib/thumb'
import { fmtExposure, fmtTaken } from '../lib/format'
import { rpc } from '../lib/rpc'
import { useApp } from '../stores/app'
import { usePhotoDetail } from './Inspector'
import { IconButton, Stars, cx } from './ui'

/**
 * Full-window viewer (BRW-05, UI_UX §4.4): progressive load (thumb → preview/original), fit/100%,
 * wheel zoom at cursor, drag pan, ±2 prefetch, filmstrip. Overlays (face boxes, focus check) plug in.
 */

export interface ViewerOverlayProps {
  detail: PhotoDetailDTO
  /** Displayed image rectangle in viewer-container CSS pixels. */
  rect: { x: number; y: number; w: number; h: number }
}
const overlays: ComponentType<ViewerOverlayProps>[] = []
export function registerViewerOverlay(c: ComponentType<ViewerOverlayProps>): void {
  overlays.push(c)
}

export const viewerState = { rotation: 0 }

export function fullUrl(d: Pick<PhotoDetailDTO, 'id' | 'nativeViewable' | 'off' | 'tv'>): string {
  if (d.off) return thumbUrl(d.id, 640, d.tv)
  return d.nativeViewable ? originalUrl(d.id) : previewUrl(d.id)
}

function prefetch(index: number) {
  for (const d of [1, -1, 2, -2]) {
    const t = tiles.get(index + d)
    if (!t || t.mt === 'video') continue
    const img = new Image()
    img.decoding = 'async'
    img.src = thumbUrl(t.id, 640, t.tv)
  }
}

export function Viewer() {
  const focusIndex = useApp((s) => s.focusIndex)
  const total = useApp((s) => s.total)
  useTilesVersion()
  const tile = tiles.get(focusIndex)
  const { detail } = usePhotoDetail(tile?.id ?? null)
  const [zoom, setZoom] = useState<'fit' | number>('fit')
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [box, setBox] = useState({ w: 1, h: 1 })
  const [fullLoaded, setFullLoaded] = useState(false)
  const [info, setInfo] = useState(true)
  const [strip, setStrip] = useState(true)
  const [rotation, setRotation] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const go = useCallback(
    (delta: number) => {
      const st = useApp.getState()
      const i = Math.max(0, Math.min(st.total - 1, st.focusIndex + delta))
      tiles.ensure(i - 5, i + 5)
      const t = tiles.get(i)
      if (t) st.select(t.id, i, 'single')
    },
    []
  )

  useEffect(() => {
    setZoom('fit')
    setPan({ x: 0, y: 0 })
    setFullLoaded(false)
    setNatural(null)
    setRotation(0)
    tiles.ensure(focusIndex - 10, focusIndex + 10)
    prefetch(focusIndex)
    if (tile) void rpc('photo.markViewed', { id: tile.id }).catch(() => undefined)
  }, [tile?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    viewerState.rotation = rotation
  }, [rotation])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea')) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') (go(1), e.preventDefault())
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') (go(-1), e.preventDefault())
      else if (e.key === 'Escape') useApp.getState().set('viewerOpen', false)
      else if (e.key === 'z' || e.key === 'Z') setZoom((z) => (z === 'fit' ? 1 : 'fit'))
      else if (e.key === 'Tab') (e.preventDefault(), setInfo((v) => !v))
      else if (e.key === 'f' && !e.shiftKey && !e.metaKey) setStrip((v) => !v)
      else if (e.key === 'r' && !e.metaKey) setRotation((r) => (r + 90) % 360)
      else if (e.key === 'R' && !e.metaKey) setRotation((r) => (r + 270) % 360)
      else if (e.key === 'Home') go(-1e9)
      else if (e.key === 'End') go(1e9)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  const rotated = rotation % 180 !== 0
  const nw = natural ? (rotated ? natural.h : natural.w) : (detail?.w ?? tile?.w ?? 1)
  const nh = natural ? (rotated ? natural.w : natural.h) : (detail?.h ?? tile?.h ?? 1)
  const fitScale = Math.min(box.w / nw, box.h / nh, 1)
  const scale = zoom === 'fit' ? fitScale : zoom
  const dw = nw * scale
  const dh = nh * scale
  const rect = { x: (box.w - dw) / 2 + pan.x, y: (box.h - dh) / 2 + pan.y, w: dw, h: dh }

  const onWheel = (e: WheelEvent) => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const cx0 = e.clientX - r.left
    const cy0 = e.clientY - r.top
    const next = Math.max(0.05, Math.min(16, scale * Math.exp(-e.deltaY * 0.0025)))
    const k = next / scale
    setPan({ x: (cx0 - box.w / 2) * (1 - k) + pan.x * k, y: (cy0 - box.h / 2) * (1 - k) + pan.y * k })
    setZoom(next)
  }
  const onDown = (e: MouseEvent) => {
    if (zoom === 'fit') return
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
  }
  const onMove = (e: MouseEvent) => {
    if (!drag.current) return
    setPan({ x: drag.current.px + e.clientX - drag.current.x, y: drag.current.py + e.clientY - drag.current.y })
  }

  if (!tile) return null
  const isVideo = tile.mt === 'video'
  const thumb = thumbUrl(tile.id, 640, tile.tv)
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-black text-white" role="dialog" aria-label="Viewer">
      <div className="drag flex h-10 shrink-0 items-center gap-2 bg-black/80 px-3 pl-[80px]">
        <div className="no-drag flex-1 truncate text-[13px]">
          {tile.name} <span className="text-white/50 tabular">· {focusIndex + 1} / {total}</span>
        </div>
        <div className="no-drag">
          <Stars value={detail?.rating ?? tile.rating} />
        </div>
        <IconButton label="Info (Tab)" active={info} onClick={() => setInfo(!info)} className="text-white/70">
          <Info size={15} />
        </IconButton>
        <IconButton label="Close (Esc)" onClick={() => useApp.getState().set('viewerOpen', false)} className="text-white/70">
          <X size={16} />
        </IconButton>
      </div>
      <div
        ref={ref}
        className={cx('relative min-h-0 flex-1 overflow-hidden', zoom !== 'fit' && 'cursor-grab')}
        onWheel={onWheel}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => (drag.current = null)}
        onDoubleClick={() => setZoom((z) => (z === 'fit' ? 1 : 'fit'))}
      >
        {isVideo && detail && !detail.off ? (
          <video key={tile.id} src={originalUrl(tile.id)} poster={thumb} controls autoPlay className="absolute inset-0 m-auto max-h-full max-w-full" />
        ) : (
          <div className="absolute" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
            <div
              className="absolute left-1/2 top-1/2"
              style={{
                width: rotated ? rect.h : rect.w,
                height: rotated ? rect.w : rect.h,
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`
              }}
            >
              <img src={thumb} alt="" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
              {detail && (
                <img
                  key={detail.id}
                  src={fullUrl(detail)}
                  alt={tile.name}
                  decoding="async"
                  draggable={false}
                  onLoad={(e) => {
                    setFullLoaded(true)
                    const im = e.currentTarget
                    if (detail.nativeViewable) setNatural({ w: im.naturalWidth, h: im.naturalHeight })
                    else if (detail.w && detail.h) setNatural({ w: detail.w, h: detail.h })
                  }}
                  className={cx('absolute inset-0 h-full w-full object-contain', fullLoaded ? 'opacity-100' : 'opacity-0')}
                  style={{ imageRendering: scale > 2 ? 'pixelated' : 'auto' }}
                />
              )}
            </div>
            {detail && rotation === 0 && overlays.map((O, i) => <O key={i} detail={detail} rect={{ x: 0, y: 0, w: rect.w, h: rect.h }} />)}
          </div>
        )}
        <button aria-label="Previous" onClick={() => go(-1)} className="absolute left-0 top-0 flex h-full w-16 items-center justify-center text-white/0 hover:text-white/80">
          <ChevronLeft size={32} />
        </button>
        <button aria-label="Next" onClick={() => go(1)} className="absolute right-0 top-0 flex h-full w-16 items-center justify-center text-white/0 hover:text-white/80">
          <ChevronRight size={32} />
        </button>
        {zoom !== 'fit' && <div className="absolute bottom-3 left-3 rounded bg-black/60 px-2 py-0.5 text-xs tabular">{Math.round(scale * 100)}%</div>}
        {info && detail && (
          <div className="pointer-events-none absolute bottom-3 right-3 max-w-sm rounded-lg bg-black/60 px-3 py-2 text-xs leading-5 backdrop-blur">
            <div className="font-medium">{fmtTaken(detail.taken)}</div>
            {detail.exif && (
              <div className="text-white/70 tabular">
                {[detail.exif.model, detail.exif.lens].filter(Boolean).join(' · ')}
                <br />
                {[detail.exif.fNumber && `ƒ/${detail.exif.fNumber}`, detail.exif.exposure && fmtExposure(detail.exif.exposure), detail.exif.iso && `ISO ${detail.exif.iso}`, detail.exif.focal && `${detail.exif.focal}mm`]
                  .filter(Boolean)
                  .join('  ')}
              </div>
            )}
            {detail.location?.city && (
              <div className="text-white/70">
                {[detail.location.city, detail.location.admin1, detail.location.country].filter(Boolean).join(', ')}
              </div>
            )}
            {detail.w && <div className="text-white/50 tabular">{detail.w} × {detail.h}</div>}
          </div>
        )}
      </div>
      {strip && <Filmstrip index={focusIndex} total={total} />}
    </div>
  )
}

function Filmstrip({ index, total }: { index: number; total: number }) {
  const start = Math.max(0, index - 12)
  const end = Math.min(total, index + 13)
  useEffect(() => tiles.ensure(start, end), [start, end])
  const items: number[] = []
  for (let i = start; i < end; i++) items.push(i)
  return (
    <div className="flex h-[72px] shrink-0 items-center justify-center gap-1 overflow-hidden bg-black/90 px-2">
      {items.map((i) => {
        const t = tiles.get(i)
        return (
          <button
            key={i}
            onClick={() => t && useApp.getState().select(t.id, i, 'single')}
            className={cx('h-14 w-14 shrink-0 overflow-hidden rounded-sm', i === index ? 'ring-2 ring-accent' : 'opacity-60 hover:opacity-100')}
          >
            {t && <img src={thumbUrl(t.id, 160, t.tv)} alt="" className="h-full w-full object-cover" draggable={false} />}
          </button>
        )
      })}
    </div>
  )
}
