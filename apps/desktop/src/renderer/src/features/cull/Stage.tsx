import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Layers, Play, ZoomIn } from 'lucide-react'
import { t as tr, type MessageKey } from '@shared/i18n'
import type { TileDTO } from '@shared/types'
import { thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { Stars, cx } from '../../components/ui'
import { fitUrl, hiResUrl } from '../viewer/media'
import { startCull } from './actions'
import { detailOf, focusOne, useAsync } from './data'
import { containPoint, zoomTarget, type Point } from './focus'
import type { Mark } from './logic'
import { stackLabel } from './stacks'
import { BestBadge } from './BestBadge'

const MARK_STYLE: Record<Mark, { label: MessageKey; cls: string }> = {
  pick: { label: 'cull.stage.mark.pick', cls: 'bg-ok text-white' },
  reject: { label: 'cull.stage.mark.reject', cls: 'bg-err text-white' },
  skip: { label: 'cull.stage.mark.skip', cls: 'bg-elev text-muted' }
}

/** The current photo: fit view (click zooms to 100 % there) or a draggable 100 % view, with marks and info. */
export function Stage({
  id,
  t,
  mark,
  zoom,
  setZoom,
  position
}: {
  id: number
  t: TileDTO | undefined
  mark: Mark | null
  zoom: Point | null
  setZoom: (z: Point | null) => void
  position: string
}) {
  const d = useAsync(id, detailOf, t?.tv ?? 0)
  const focus = useAsync(id, focusOne, t?.tv ?? 0)
  const fit = d ? (d.mt === 'video' ? thumbUrl(id, 640, d.tv) : fitUrl(d)) : null
  const hi = d && d.mt !== 'video' ? (hiResUrl(d) ?? fit) : null
  const [loaded, setLoaded] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [nat, setNat] = useState<{ src: string; w: number; h: number } | null>(null)
  const drag = useRef<{ x: number; y: number; l: number; t: number } | null>(null)

  const target = useMemo(() => zoomTarget(zoom, focus?.faces), [zoom, focus])

  useEffect(() => {
    const el = scroller.current
    if (!el || !target || !nat || nat.src !== hi) return
    const dpr = window.devicePixelRatio || 1
    el.scrollLeft = Math.max(0, (nat.w / dpr) * target.x - el.clientWidth / 2)
    el.scrollTop = Math.max(0, (nat.h / dpr) * target.y - el.clientHeight / 2)
  }, [target, nat, hi])

  const onFitClick = (e: MouseEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    const p = containPoint(img.getBoundingClientRect(), { w: img.naturalWidth, h: img.naturalHeight }, { x: e.clientX, y: e.clientY })
    if (p) setZoom(p)
  }

  const dpr = window.devicePixelRatio || 1
  return (
    <div className="absolute inset-0 bg-black">
      {zoom && hi ? (
        <div
          ref={scroller}
          className="h-full w-full cursor-grab overflow-auto active:cursor-grabbing"
          onMouseDown={(e) => {
            const el = scroller.current
            if (el) drag.current = { x: e.clientX, y: e.clientY, l: el.scrollLeft, t: el.scrollTop }
          }}
          onMouseMove={(e) => {
            const el = scroller.current
            const g = drag.current
            if (!el || !g || !(e.buttons & 1)) return
            el.scrollLeft = g.l - (e.clientX - g.x)
            el.scrollTop = g.t - (e.clientY - g.y)
          }}
          onMouseUp={() => (drag.current = null)}
          onDoubleClick={() => setZoom(null)}
        >
          <img
            src={hi}
            alt=""
            draggable={false}
            onLoad={(e) => setNat({ src: hi, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            style={nat && nat.src === hi ? { width: nat.w / dpr, height: nat.h / dpr, maxWidth: 'none' } : { maxWidth: 'none', visibility: 'hidden' }}
          />
        </div>
      ) : (
        <>
          <img src={thumbUrl(id, 640, t?.tv ?? d?.tv ?? 0)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain p-3 blur-[1px]" />
          {fit && (
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- pointer shortcut for "zoom here"; the keyboard equivalent is Z
            <img
              key={fit}
              src={fit}
              alt=""
              draggable={false}
              onLoad={() => setLoaded(fit)}
              onClick={onFitClick}
              title={tr('cull.stage.zoomHint')}
              className={cx(
                'absolute inset-0 h-full w-full cursor-zoom-in object-contain p-3 transition-opacity duration-100',
                loaded === fit ? 'opacity-100' : 'opacity-0'
              )}
            />
          )}
        </>
      )}
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
        {mark && (
          <span className={cx('rounded px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wide', MARK_STYLE[mark].cls)}>
            {tr(MARK_STYLE[mark].label)}
          </span>
        )}
        {t?.flag && t.flag !== mark && (
          <span className={cx('rounded px-2 py-0.5 text-[11px] font-semibold uppercase', t.flag === 'pick' ? 'bg-ok/60 text-white' : 'bg-err/60 text-white')}>
            {t.flag}
          </span>
        )}
        {t?.best && <BestBadge reasons={t.best} />}
        {d?.mt === 'video' && (
          <span className="flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
            <Play size={10} fill="white" /> {tr('cull.stage.video')}
          </span>
        )}
        {zoom && (
          <span className="flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
            <ZoomIn size={11} /> {tr('cull.stage.zoomed')}
          </span>
        )}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 flex flex-col items-end gap-1 text-[11px] text-white/80 drop-shadow">
        <span className="tabular">{position}</span>
        {t && <span className="max-w-[320px] truncate">{t.name}</span>}
        {t && <span>{fmtTaken(t.taken)}</span>}
        {t && t.rating > 0 && <Stars value={t.rating} size={11} />}
      </div>
      {t?.stackHead && t.stackKind && t.stackId !== undefined && (
        <button
          className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 text-[11px] text-white hover:bg-black/90"
          onClick={() => void startCull(t.stackId)}
          title={tr('cull.stage.stackHint')}
        >
          <Layers size={12} /> {tr('cull.stage.cullStack', { label: stackLabel(t.stackKind), count: t.stackCount ?? 0 })}
        </button>
      )}
    </div>
  )
}
