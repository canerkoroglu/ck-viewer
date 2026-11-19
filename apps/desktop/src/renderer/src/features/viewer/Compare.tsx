import { useCallback, useEffect, useRef, useState, type MouseEvent as RMouseEvent, type WheelEvent } from 'react'
import { Link2, Link2Off, X } from 'lucide-react'
import { thumbUrl } from '../../lib/thumb'
import { fmtExposure, fmtTaken } from '../../lib/format'
import { rpc } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { isTypingTarget } from '../../lib/dom'
import { useApp } from '../../stores/app'
import { fitUrl } from './media'
import { usePhotoDetail } from '../../components/Inspector'
import { IconButton, LABEL_COLORS, Stars, cx } from '../../components/ui'
import { cullKeyFor, focusPhoto } from './actions'
import { useElementSize, useResetOnChange } from './hooks'
import { compareGrid, zoomStep } from './logic'
import { useUx, zoomBus } from './store'
import { t } from '@shared/i18n'
import { rich, span } from '../../lib/rich'

/**
 * Compare (BRW-14, UI_UX §4.5): 2–4 panes with synced zoom/pan (Mod+L toggles link); rating keys apply to the
 * focused pane. Zoom is stored relative to each pane's fit scale and pan as a fraction of the displayed image,
 * so linked panes stay aligned even when the photos differ in resolution.
 */

interface PaneView {
  /** Multiplier of the pane's fit scale (1 = fit). */
  k: number
  /** Pan offset as a fraction of the displayed image size. */
  x: number
  y: number
}
const FIT: PaneView = { k: 1, x: 0, y: 0 }

export function Compare({ ids }: { ids: number[] }) {
  const [linked, setLinked] = useState(true)
  const [focus, setFocus] = useState(0)
  const [shared, setShared] = useState<PaneView>(FIT)
  const [own, setOwn] = useState<PaneView[]>(() => ids.map(() => FIT))
  // Each pane reports its fit scale so 100 % / zoom steps can be computed for the focused pane.
  const fits = useRef<number[]>([])
  const { cols, rows } = compareGrid(ids.length)

  // Removing a pane keeps the remaining panes' views by position and clamps the focus.
  useResetOnChange(ids, () => {
    setOwn((o) => ids.map((_, i) => o[i] ?? FIT))
    setFocus((f) => Math.min(f, ids.length - 1))
  })

  const viewOf = (i: number) => (linked ? shared : (own[i] ?? FIT))
  const setView = useCallback(
    (i: number, fn: (v: PaneView) => PaneView) => {
      if (linked) setShared(fn)
      else setOwn((o) => o.map((v, j) => (j === i ? fn(v) : v)))
    },
    [linked]
  )

  const close = useCallback(() => {
    useUx.getState().set('compare', null)
    void focusPhoto(ids[focus])
  }, [ids, focus])

  const zoom = useCallback(
    (z: 1 | -1 | 'fit' | '100') => {
      const fit = fits.current[focus] || 1
      setView(focus, (v) => {
        if (z === 'fit') return FIT
        if (z === '100') return v.k * fit > 0.999 && v.k * fit < 1.001 ? FIT : { ...v, k: 1 / fit }
        return { ...v, k: zoomStep(v.k * fit, z) / fit }
      })
    },
    [focus, setView]
  )

  useEffect(() => zoomBus.on((z) => zoom(z)), [zoom])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (st.palette || st.shortcuts || isTypingTarget(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault()
        e.stopPropagation()
        if (!linked) setShared(own[focus] ?? FIT)
        return setLinked(!linked)
      }
      if (mod && e.key === '0') return void (e.preventDefault(), e.stopPropagation(), zoom('fit'))
      if (mod) return
      e.stopPropagation()
      if (e.key === 'Escape') return void (e.preventDefault(), close())
      if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) return void (e.preventDefault(), setFocus((f) => (f + 1) % ids.length))
      if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) return void (e.preventDefault(), setFocus((f) => (f + ids.length - 1) % ids.length))
      if (e.key === 'z' || e.key === 'Z') return zoom('100')
      if (ids[focus] !== undefined && cullKeyFor(e, ids[focus])) e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close, focus, ids, linked, own, zoom])

  const remove = (i: number) => {
    const next = ids.filter((_, j) => j !== i)
    useUx.getState().set('compare', next.length >= 2 ? next : null)
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal aria-label={t('viewer.compare.dialog')}>
      <div className="drag flex h-10 shrink-0 items-center gap-2 bg-black/80 px-3 pl-[80px]">
        <div className="no-drag flex-1 text-[13px]">{rich('viewer.compare.title', { count: ids.length, muted: span('text-white/50') })}</div>
        <IconButton
          label={linked ? t('viewer.compare.unlink') : t('viewer.compare.link')}
          active={linked}
          onClick={() => setLinked(!linked)}
          className="text-white/80"
        >
          {linked ? <Link2 size={15} /> : <Link2Off size={15} />}
        </IconButton>
        <IconButton label={t('viewer.toolbar.closeEsc')} onClick={close} className="text-white/70">
          <X size={16} />
        </IconButton>
      </div>
      <div className="grid min-h-0 flex-1 gap-px bg-white/10" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {ids.map((id, i) => (
          <Pane
            key={id}
            id={id}
            focused={i === focus}
            view={viewOf(i)}
            onFocus={() => setFocus(i)}
            onView={(fn) => setView(i, fn)}
            onFit={(f) => (fits.current[i] = f)}
            onRemove={() => remove(i)}
          />
        ))}
      </div>
    </div>
  )
}

function Pane({
  id,
  focused,
  view,
  onFocus,
  onView,
  onFit,
  onRemove
}: {
  id: number
  focused: boolean
  view: PaneView
  onFocus: () => void
  onView: (fn: (v: PaneView) => PaneView) => void
  onFit: (fit: number) => void
  onRemove: () => void
}) {
  const { detail } = usePhotoDetail(id)
  const ref = useRef<HTMLDivElement>(null)
  const box = useElementSize(ref, { w: 1, h: 1 })
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)

  const nw = natural?.w ?? detail?.w ?? 1
  const nh = natural?.h ?? detail?.h ?? 1
  const fit = Math.min(box.w / nw, box.h / nh, 1)
  useEffect(() => onFit(fit), [fit, onFit])
  const scale = fit * view.k
  const dw = nw * scale
  const dh = nh * scale
  const left = (box.w - dw) / 2 + view.x * dw
  const top = (box.h - dh) / 2 + view.y * dh

  const onWheel = (e: WheelEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    const cx0 = e.clientX - r.left - box.w / 2
    const cy0 = e.clientY - r.top - box.h / 2
    const f = Math.exp(-e.deltaY * 0.0025)
    onView((v) => {
      const k = Math.max(0.05 / fit, Math.min(16 / fit, v.k * f))
      const w0 = nw * fit * v.k
      const h0 = nh * fit * v.k
      const w1 = nw * fit * k
      const h1 = nh * fit * k
      // Keep the image point under the cursor fixed.
      const fx = (cx0 - v.x * w0) / w0
      const fy = (cy0 - v.y * h0) / h0
      return { k, x: cx0 / w1 - fx, y: cy0 / h1 - fy }
    })
  }
  const onDown = (e: RMouseEvent) => {
    onFocus()
    if (view.k <= 1) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
  }
  const onMove = (e: RMouseEvent) => {
    const d = drag.current
    if (!d) return
    onView((v) => ({ ...v, x: d.vx + (e.clientX - d.x) / dw, y: d.vy + (e.clientY - d.y) / dh }))
  }

  const ex = detail?.exif
  return (
    <div className={cx('relative flex min-h-0 min-w-0 flex-col bg-black', focused && 'ring-2 ring-inset ring-accent')} aria-current={focused}>
      <div
        ref={ref}
        className={cx('relative min-h-0 flex-1 overflow-hidden', view.k > 1 && 'cursor-grab')}
        onWheel={onWheel}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={() => (drag.current = null)}
        onMouseLeave={() => (drag.current = null)}
        onDoubleClick={() => onView((v) => (v.k === 1 ? { ...v, k: 1 / fit } : FIT))}
      >
        {detail && (
          <div className="absolute" style={{ left, top, width: dw, height: dh }}>
            <img src={thumbUrl(id, 640, detail.tv)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" />
            <img
              src={fitUrl(detail)}
              alt={detail.file?.name ?? ''}
              draggable={false}
              decoding="async"
              onLoad={(e) => {
                setLoaded(true)
                if (detail.nativeViewable) setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
              }}
              className={cx('absolute inset-0 h-full w-full object-contain', loaded ? 'opacity-100' : 'opacity-0')}
              style={{ imageRendering: scale > 2 ? 'pixelated' : 'auto' }}
            />
          </div>
        )}
        {view.k !== 1 && <div className="absolute bottom-2 left-2 rounded bg-black/60 px-1.5 text-[11px] tabular">{Math.round(scale * 100)}%</div>}
        <button
          aria-label={t('viewer.compare.remove')}
          title={t('viewer.compare.remove')}
          onClick={onRemove}
          className="absolute right-2 top-2 rounded-full bg-black/60 p-1 text-white/70 hover:text-white"
        >
          <X size={13} />
        </button>
      </div>
      {detail && (
        <div className="flex h-12 shrink-0 items-center gap-3 border-t border-white/10 bg-black/80 px-3 text-[12px]">
          <div className="min-w-0 flex-1">
            <div className="truncate">{detail.file?.name}</div>
            <div className="truncate text-white/60 tabular">
              {[
                fmtTaken(detail.taken),
                ex?.fNumber && `ƒ/${ex.fNumber}`,
                ex?.exposure && fmtExposure(ex.exposure),
                ex?.iso && `ISO ${ex.iso}`,
                detail.w && `${detail.w}×${detail.h}`
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
          {detail.label && (
            <span className="flex items-center gap-1 text-white/70">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: LABEL_COLORS[detail.label] }} />
              {detail.label}
            </span>
          )}
          {detail.flag && <span className={cx('text-[11px] uppercase', detail.flag === 'reject' ? 'text-err' : 'text-white/80')}>{detail.flag}</span>}
          <Stars
            value={detail.rating}
            onChange={(rating) => void rpc('photo.setRating', { sel: { include: [id] }, rating }).catch((e: unknown) => toastError(e, 'compare.rating'))}
            size={13}
          />
        </div>
      )}
    </div>
  )
}
