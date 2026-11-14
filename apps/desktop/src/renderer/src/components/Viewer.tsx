import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type WheelEvent, type MouseEvent } from 'react'
import { ChevronLeft, ChevronRight, Expand, Info, Presentation, X } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { tiles, useTilesVersion } from '../lib/tiles'
import { originalUrl, previewUrl, thumbUrl } from '../lib/thumb'
import { fmtBytes, fmtExposure, fmtTaken } from '../lib/format'
import { isMac, rpc } from '../lib/rpc'
import { useApp } from '../stores/app'
import { usePhotoDetail } from './Inspector'
import { IconButton, LABEL_COLORS, Stars, cx } from './ui'
import { nextInfoMode, shuttle, zoomStep, type InfoMode } from '../features/viewer/logic'
import { useUx, viewerPrefs, zoomBus } from '../features/viewer/store'
import { isTypingTarget, startSlideshow, toggleFullscreen } from '../features/viewer/actions'

/**
 * Full-window viewer (BRW-05, UI_UX §4.4): progressive load (thumb → preview/original), fit/100%,
 * wheel zoom at cursor, drag pan, ±2 prefetch, filmstrip, info overlay cycle (none → basic → EXIF),
 * auto-advance after rating, video J/K/L shuttle + frame step. Overlays (face boxes, focus check) plug in.
 *
 * Key routing: App.tsx's global handler applies rating/label/flag keys (and returns early while the viewer is
 * open); this component handles navigation/zoom keys. Video keys that collide with global ones (`.` favorite)
 * are taken in the capture phase and stopped, so nothing fires twice.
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

const INFO_KEY = 'ck.viewer.info'
const FRAME_S = 1 / 30
/** Keys that rate/label/flag in App.tsx's global handler (UI_UX §7) and trigger auto-advance. */
const CULL_KEY = /^[0-9^pPxXuU]$/

/** J/K/L shuttle on a <video>: forward via playbackRate, backward by stepping currentTime per frame. */
function useShuttle(video: () => HTMLVideoElement | null) {
  const reverse = useRef<{ raf: number; rate: number } | null>(null)
  const stopReverse = () => {
    if (!reverse.current) return
    cancelAnimationFrame(reverse.current.raf)
    reverse.current = null
  }
  useEffect(() => stopReverse, [])
  const current = (): number => {
    const v = video()
    if (!v) return 0
    if (reverse.current) return reverse.current.rate
    return v.paused ? 0 : v.playbackRate
  }
  const apply = (rate: number) => {
    const v = video()
    if (!v) return
    stopReverse()
    if (rate === 0) return v.pause()
    if (rate > 0) {
      v.playbackRate = rate
      return void v.play().catch(() => undefined)
    }
    v.pause()
    let last = performance.now()
    const tick = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      v.currentTime = Math.max(0, v.currentTime + rate * dt)
      if (v.currentTime <= 0) return stopReverse()
      if (reverse.current) reverse.current.raf = requestAnimationFrame(tick)
    }
    reverse.current = { raf: requestAnimationFrame(tick), rate }
  }
  // Stable identity: closures only touch refs (`reverse`, the video getter's ref).
  return useMemo(
    () => ({
      key: (k: 'j' | 'k' | 'l') => apply(shuttle(current(), k)),
      frame: (dir: 1 | -1) => {
        const v = video()
        if (!v) return
        apply(0)
        v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + dir * FRAME_S))
      },
      /** Cancel a reverse shuttle (when the photo changes). */
      reset: stopReverse
    }),
    [] // eslint-disable-line react-hooks/exhaustive-deps
  )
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
  const [info, setInfo] = useState<InfoMode>(() => {
    const v = localStorage.getItem(INFO_KEY)
    return v === 'none' || v === 'exif' ? v : 'basic'
  })
  useEffect(() => localStorage.setItem(INFO_KEY, info), [info])
  const [strip, setStrip] = useState(true)
  const [rotation, setRotation] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const shuttleCtl = useShuttle(() => videoRef.current)
  const isVideo = tile?.mt === 'video'

  const go = useCallback((delta: number) => {
    const st = useApp.getState()
    const i = Math.max(0, Math.min(st.total - 1, st.focusIndex + delta))
    tiles.ensure(i - 5, i + 5)
    const t = tiles.get(i)
    if (t) st.select(t.id, i, 'single')
  }, [])

  useEffect(() => {
    setZoom('fit')
    setPan({ x: 0, y: 0 })
    setFullLoaded(false)
    setNatural(null)
    setRotation(0)
    shuttleCtl.reset()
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

  const rotated = rotation % 180 !== 0
  const nw = natural ? (rotated ? natural.h : natural.w) : (detail?.w ?? tile?.w ?? 1)
  const nh = natural ? (rotated ? natural.w : natural.h) : (detail?.h ?? tile?.h ?? 1)
  const fitScale = Math.min(box.w / nw, box.h / nh, 1)
  const scale = zoom === 'fit' ? fitScale : zoom
  const dw = nw * scale
  const dh = nh * scale
  const rect = { x: (box.w - dw) / 2 + pan.x, y: (box.h - dh) / 2 + pan.y, w: dw, h: dh }

  /** Zoom to `next` keeping the view centre fixed (keyboard / menu zoom). */
  const zoomCentered = useCallback(
    (next: number | 'fit') => {
      if (next === 'fit') {
        setZoom('fit')
        setPan({ x: 0, y: 0 })
        return
      }
      const k = next / scale
      setPan((p) => ({ x: p.x * k, y: p.y * k }))
      setZoom(next)
    },
    [scale]
  )

  // View menu Mod+= / Mod+- (routed by the viewer feature) and Mod+0; compare handles its own when on top.
  useEffect(
    () =>
      zoomBus.on((z) => {
        if (useUx.getState().compare) return
        zoomCentered(z === 'fit' ? 'fit' : zoomStep(scale, z))
      }),
    [scale, zoomCentered]
  )

  // Capture phase: video keys that would otherwise also reach App.tsx's global handler ('.' = favorite).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (!isVideo || !videoRef.current || st.palette || st.shortcuts || isTypingTarget(e.target)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'j' || k === 'k' || k === 'l') shuttleCtl.key(k)
      else if (e.key === ',') shuttleCtl.frame(-1)
      else if (e.key === '.') shuttleCtl.frame(1)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isVideo, shuttleCtl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (st.palette || st.shortcuts || isTypingTarget(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      if (mod) {
        if (e.key === '0') (e.preventDefault(), zoomCentered('fit'))
        // Mod+=/- arrive as menu commands; Mod+Ctrl+F is bound by the View menu's togglefullscreen role.
        return
      }
      // F11 on macOS isn't covered by the menu role (which binds ⌃⌘F there).
      if (e.key === 'F11' && isMac) return void (e.preventDefault(), toggleFullscreen())
      if (e.altKey) return
      if (CULL_KEY.test(e.key) && (viewerPrefs.autoAdvance || e.getModifierState('CapsLock'))) {
        // App.tsx applies the rating synchronously to the current photo; advance afterwards.
        setTimeout(() => go(1), 0)
        return
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') (go(1), e.preventDefault())
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') (go(-1), e.preventDefault())
      else if (e.key === 'Escape') useApp.getState().set('viewerOpen', false)
      else if (e.key === 'z' || e.key === 'Z') setZoom((z) => (z === 'fit' ? 1 : 'fit'))
      else if (e.key === 'Tab') (e.preventDefault(), setInfo(nextInfoMode))
      // Compare lower-cased keys with Shift explicitly so Caps Lock (auto-advance mode) doesn't flip meanings.
      else if (e.key.toLowerCase() === 'f' && !e.shiftKey) setStrip((v) => !v)
      else if (e.key.toLowerCase() === 'r') setRotation((r) => (r + (e.shiftKey ? 270 : 90)) % 360)
      else if (e.key === 'Home') go(-1e9)
      else if (e.key === 'End') go(1e9)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, zoomCentered])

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
        <IconButton label="Slideshow (⌘⇧S)" onClick={() => void startSlideshow()} className="text-white/70">
          <Presentation size={15} />
        </IconButton>
        <IconButton label={`Info: ${info} (Tab)`} active={info !== 'none'} onClick={() => setInfo(nextInfoMode(info))} className="text-white/70">
          <Info size={15} />
        </IconButton>
        <IconButton label={isMac ? 'Full screen (⌃⌘F)' : 'Full screen (F11)'} onClick={toggleFullscreen} className="text-white/70">
          <Expand size={15} />
        </IconButton>
        <IconButton label="Close (Esc)" onClick={() => useApp.getState().set('viewerOpen', false)} className="text-white/70">
          <X size={16} />
        </IconButton>
      </div>
      <div
        ref={ref}
        className={cx('relative min-h-0 flex-1 overflow-hidden', zoom !== 'fit' && 'cursor-grab')}
        onWheel={isVideo ? undefined : onWheel}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => (drag.current = null)}
        onDoubleClick={() => !isVideo && setZoom((z) => (z === 'fit' ? 1 : 'fit'))}
      >
        {isVideo && detail && !detail.off ? (
          <video
            ref={videoRef}
            key={tile.id}
            src={originalUrl(tile.id)}
            poster={thumb}
            controls
            autoPlay
            aria-label={`${tile.name} (J/K/L shuttle, , and . frame step)`}
            className="absolute inset-0 m-auto max-h-full max-w-full"
          />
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
        <button aria-label="Previous" onClick={() => go(-1)} className={cx('absolute left-0 top-0 flex w-16 items-center justify-center text-white/0 hover:text-white/80', isVideo ? 'h-[calc(100%-56px)]' : 'h-full')}>
          <ChevronLeft size={32} />
        </button>
        <button aria-label="Next" onClick={() => go(1)} className={cx('absolute right-0 top-0 flex w-16 items-center justify-center text-white/0 hover:text-white/80', isVideo ? 'h-[calc(100%-56px)]' : 'h-full')}>
          <ChevronRight size={32} />
        </button>
        {zoom !== 'fit' && <div className="absolute bottom-3 left-3 rounded bg-black/60 px-2 py-0.5 text-xs tabular">{Math.round(scale * 100)}%</div>}
        {info !== 'none' && detail && <InfoOverlay detail={detail} mode={info} raised={isVideo} />}
      </div>
      {strip && <Filmstrip index={focusIndex} total={total} />}
    </div>
  )
}

function InfoOverlay({ detail, mode, raised }: { detail: PhotoDetailDTO; mode: Exclude<InfoMode, 'none'>; raised: boolean }) {
  const ex = detail.exif
  const place = detail.location && [detail.location.city, detail.location.admin1, detail.location.country].filter(Boolean).join(', ')
  const exposure = ex && [ex.fNumber && `ƒ/${ex.fNumber}`, ex.exposure && fmtExposure(ex.exposure), ex.iso && `ISO ${ex.iso}`, ex.focal && `${ex.focal}mm`].filter(Boolean).join('  ')
  return (
    <div
      className={cx('pointer-events-none absolute right-3 max-w-sm rounded-lg bg-black/60 px-3 py-2 text-xs leading-5 backdrop-blur', raised ? 'bottom-16' : 'bottom-3')}
      aria-live="polite"
    >
      {detail.title && <div className="font-medium">{detail.title}</div>}
      <div className="font-medium">{fmtTaken(detail.taken)}</div>
      {place && <div className="text-white/70">{place}</div>}
      {detail.w && (
        <div className="text-white/50 tabular">
          {detail.w} × {detail.h}
          {detail.label && (
            <span className="ml-2 inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: LABEL_COLORS[detail.label] }} />
              {detail.label}
            </span>
          )}
          {detail.flag && <span className="ml-2 uppercase">{detail.flag}</span>}
        </div>
      )}
      {mode === 'exif' && (
        <div className="mt-1 border-t border-white/15 pt-1 text-white/70 tabular">
          {ex && (
            <>
              <div>{[ex.make && !ex.model?.startsWith(ex.make) ? ex.make : null, ex.model].filter(Boolean).join(' ') || '—'}</div>
              {ex.lens && <div>{ex.lens}</div>}
              {exposure && <div>{exposure}</div>}
              {(ex.focal35 || ex.bias !== null || ex.flash !== null) && (
                <div>
                  {[ex.focal35 && `${ex.focal35}mm (35mm eq.)`, ex.bias !== null && ex.bias !== 0 && `${ex.bias > 0 ? '+' : ''}${ex.bias} EV`, ex.flash !== null && (ex.flash & 1 ? 'Flash fired' : 'No flash')]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
              {(ex.software || ex.colorSpace) && <div>{[ex.colorSpace, ex.software].filter(Boolean).join(' · ')}</div>}
              {ex.creator && <div>© {ex.copyright || ex.creator}</div>}
            </>
          )}
          {detail.file && (
            <div className="text-white/50">
              {detail.fmt.toUpperCase()} · {fmtBytes(detail.file.size)}
              <div className="truncate" title={detail.file.path}>
                {detail.file.path}
              </div>
            </div>
          )}
          {detail.caption && <div className="mt-1 whitespace-pre-wrap text-white/80">{detail.caption}</div>}
        </div>
      )}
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
    <div className="flex h-[72px] shrink-0 items-center justify-center gap-1 overflow-hidden bg-black/90 px-2" role="listbox" aria-label="Filmstrip">
      {items.map((i) => {
        const t = tiles.get(i)
        return (
          <button
            key={i}
            role="option"
            aria-selected={i === index}
            aria-label={t?.name ?? `Photo ${i + 1}`}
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
