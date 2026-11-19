import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { isTypingTarget } from '../../lib/dom'
import { Plus, Sparkles } from 'lucide-react'
import type { FaceItemDTO } from '@shared/contract/people'
import type { ViewerOverlayProps } from '../../components/Viewer'
import { rpc } from '../../lib/rpc'
import { cx } from '../../components/ui'
import { act, useLive } from './data'
import { ageText, pct } from './logic'
import { NamePicker } from './parts'
import { useFaceUi } from './store'
import { t } from '@shared/i18n'

/**
 * Viewer overlay: face boxes + names (toggle ⇧F) and draw-a-box to add a missing face (source 'manual'). After photos
 * were dropped onto a person without a clear face (`assignTo`), clicking a box or drawing one assigns it to them.
 */
export function FaceOverlay({ detail, rect }: ViewerOverlayProps) {
  // Picking a face for a drop shows the boxes without changing the stored ⇧F preference.
  const boxes = useFaceUi((s) => s.boxes || s.assignTo !== null)
  const hover = useFaceUi((s) => s.hover)
  const drawing = useFaceUi((s) => s.drawing)
  const assignTo = useFaceUi((s) => s.assignTo)
  const setUi = useFaceUi((s) => s.set)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [pending, setPending] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const { data: faces } = useLive<FaceItemDTO[]>(
    () => (boxes || hover !== null ? rpc('people.photoFaces', { photoId: detail.id }) : Promise.resolve([])),
    ['people.changed'],
    [],
    [detail.id, boxes || hover !== null]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (e.key.toLowerCase() === 'f' && e.shiftKey && !e.metaKey) {
        e.preventDefault()
        setUi({ boxes: !useFaceUi.getState().boxes, drawing: false })
      } else if (e.key === 'Escape' && (useFaceUi.getState().drawing || pending || useFaceUi.getState().assignTo)) {
        e.stopImmediatePropagation()
        setUi({ drawing: false, assignTo: null })
        setPending(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [setUi, pending])
  // A different photo drops the half-drawn / unnamed box (state adjusted during render instead of an effect).
  const [shownId, setShownId] = useState(detail.id)
  if (shownId !== detail.id) {
    setShownId(detail.id)
    setPending(null)
    setDrag(null)
  }

  if (!boxes && hover === null) return null
  const norm = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }
  }
  const save = (box: { x: number; y: number; w: number; h: number }, target?: { personId?: number; name?: string }) => {
    setPending(null)
    setUi({ drawing: false })
    void act(
      () =>
        rpc('people.addFace', {
          photoId: detail.id,
          ...box,
          ...(target?.personId ? { personId: target.personId } : target?.name ? { name: target.name } : {})
        }),
      target?.name ? t('people.toast.added', { name: target.name }) : t('people.toast.faceAdded'),
      // Only assigning a face goes through core's undo stack; a plain manual face pushes no entry.
      !!(target?.personId || target?.name)
    )
  }
  const live = drag && { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) }
  const shown = live ?? pending
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0" style={{ width: rect.w, height: rect.h }}>
      {faces
        // The previous photo's faces stay in `faces` until this photo's load returns: never show (or assign) them here.
        .filter((f) => f.photoId === detail.id && (boxes || f.id === hover))
        .map((f) => {
          const ai = f.assignment === 'auto' || f.assignment === 'suggested'
          const name = f.personName ?? f.suggestedPersonName
          const age = f.personId ? ageText(f.personBirthDate, f.taken) : null
          const pickable = !!assignTo && f.personId !== assignTo.personId
          const label = (
            <div className="absolute left-0 top-full mt-0.5 flex items-center gap-1 whitespace-nowrap rounded bg-black/70 px-1.5 py-px text-[11px] text-white">
              {ai && <Sparkles size={10} className="text-accent" />}
              {name ?? t('people.overlay.unknown')}
              {age && <span className="text-white/60 tabular">{t('people.overlay.age', { age })}</span>}
              {ai && <span className="text-white/60 tabular">{pct(f.confidence)}</span>}
            </div>
          )
          const style = { left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%` }
          return pickable ? (
            <button
              key={f.id}
              title={t('people.overlay.thisIs', { name: assignTo.name })}
              aria-label={t('people.overlay.assignTo', { name: assignTo.name })}
              className="pointer-events-auto absolute cursor-pointer rounded-sm border-2 border-white/90 hover:border-accent hover:bg-accent/20"
              style={style}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void act(() => rpc('people.assignFaces', { faceIds: [f.id], personId: assignTo.personId }), t('people.toast.assigned', { name: assignTo.name }))
              }}
            >
              {label}
            </button>
          ) : (
            <div
              key={f.id}
              className={cx('absolute rounded-sm border-2', f.id === hover ? 'border-accent' : ai ? 'border-dashed border-white/80' : 'border-white/90')}
              style={style}
            >
              {label}
            </div>
          )
        })}
      {assignTo && (
        <div className="pointer-events-auto absolute left-2 top-2 flex items-center gap-2 rounded bg-black/70 px-2 py-1 text-[11px] text-white">
          {faces.length ? t('people.overlay.clickFace', { name: assignTo.name }) : t('people.overlay.clickFaceNone', { name: assignTo.name })}
          <button className="text-accent hover:underline" onClick={() => setUi({ assignTo: null })}>
            {t('people.overlay.done')}
          </button>
        </div>
      )}
      {boxes && (
        <button
          className={cx(
            'pointer-events-auto absolute right-2 top-2 flex items-center gap-1 rounded bg-black/70 px-2 py-1 text-[11px] text-white hover:bg-black/90',
            drawing && 'ring-2 ring-accent'
          )}
          onClick={() => setUi({ drawing: !drawing })}
        >
          <Plus size={11} /> {drawing ? t('people.overlay.dragOver') : t('people.overlay.addFace')}
        </button>
      )}
      {drawing && (
        <div
          className="pointer-events-auto absolute inset-0 cursor-crosshair"
          onPointerDown={(e) => {
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            const p = norm(e)
            setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
          }}
          onPointerMove={(e) => drag && setDrag({ ...drag, x1: norm(e).x, y1: norm(e).y })}
          onPointerUp={() => {
            if (live && live.w > 0.01 && live.h > 0.01) {
              if (assignTo) save(live, assignTo)
              else setPending(live)
            }
            setDrag(null)
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      )}
      {shown && (
        <div
          className="absolute rounded-sm border-2 border-accent"
          style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }}
        />
      )}
      {pending && (
        <div
          className="pointer-events-auto absolute z-10 w-56 rounded-md bg-panel p-2 shadow-xl ring-1 ring-line"
          style={{ left: `${Math.min(pending.x, 0.75) * 100}%`, top: `${Math.min(pending.y + pending.h, 0.9) * 100}%` }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <NamePicker autoFocus onPick={(r) => save(pending, r)} />
          <div className="mt-1.5 flex justify-end gap-2 text-[11px]">
            <button className="text-muted hover:text-fg" onClick={() => setPending(null)}>
              {t('people.overlay.cancel')}
            </button>
            <button className="text-accent hover:underline" onClick={() => save(pending)}>
              {t('people.overlay.addWithoutName')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
