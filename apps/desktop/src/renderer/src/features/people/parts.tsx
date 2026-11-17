import { Fragment, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Merge, Sparkles, User } from 'lucide-react'
import type { MergeSuggestionDTO, PersonDTO } from '@shared/contract/people'
import { faceUrl } from '../../lib/thumb'
import { native, rpc } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { PHOTO_DRAG_TYPE, readPhotoDrag } from '../../lib/photoDrag'
import { fmtCount } from '../../lib/format'
import { Button, HEADING, cx } from '../../components/ui'
import { act, openPerson } from './data'
import { pct, pickOptions, type PickResult } from './logic'
import { t, tRich } from '@shared/i18n'

/** Shared people UI parts: face crops, name autocomplete, confidence chip, drop target, merge suggestions. */

export const PERSON_DRAG_TYPE = 'application/x-ck-person'

export function FaceThumb({
  faceId,
  size = 96,
  round = true,
  className,
  title
}: {
  faceId: number | null
  size?: number
  round?: boolean
  className?: string
  title?: string
}) {
  const [failed, setFailed] = useState(false)
  // A different face gets a fresh attempt (state adjusted during render instead of an effect).
  const [shownId, setShownId] = useState(faceId)
  if (shownId !== faceId) {
    setShownId(faceId)
    setFailed(false)
  }
  const px = Math.min(384, Math.round(size * (window.devicePixelRatio || 1)))
  return (
    <div
      title={title}
      className={cx('flex shrink-0 items-center justify-center overflow-hidden bg-elev text-faint', round ? 'rounded-full' : 'rounded-md', className)}
      style={{ width: size, height: size }}
    >
      {faceId !== null && !failed ? (
        <img
          src={faceUrl(faceId, px)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <User size={size * 0.45} />
      )}
    </div>
  )
}

/** AI-derived value chip: dashed outline + Sparkles + confidence (UI_UX: AI output visually distinct). */
export function AiChip({ children, confidence }: { children: ReactNode; confidence?: number | null }) {
  return (
    <span className="inline-flex items-center gap-1 rounded border border-dashed border-accent/60 px-1.5 py-px text-[11px] text-fg">
      <Sparkles size={10} className="text-accent" />
      {children}
      {confidence !== null && confidence !== undefined && <span className="tabular text-muted">{pct(confidence)}</span>}
    </span>
  )
}

/** "Who is this?" autocomplete: Enter picks the highlighted person or creates a new one from the text. */
export function NamePicker({
  onPick,
  placeholder,
  autoFocus,
  exclude,
  className
}: {
  onPick: (r: PickResult) => void
  placeholder?: string
  autoFocus?: boolean
  exclude?: number[]
  className?: string
}) {
  const hint = placeholder ?? t('people.parts.whoIsThis')
  const [text, setText] = useState('')
  const [found, setFound] = useState<PersonDTO[]>([])
  const [hi, setHi] = useState(0)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let alive = true
    const timer = window.setTimeout(
      () =>
        void rpc('people.search', { text, limit: 8 })
          .then((r) => {
            if (!alive) return
            setFound(r)
            setHi(0)
          })
          .catch(logged('people.search')),
      text ? 80 : 0
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [text])
  const list = exclude ? found.filter((p) => !exclude.includes(p.id)) : found
  const options = pickOptions(list, text)
  const pick = (o: PickResult | undefined) => {
    if (!o) return
    onPick(o)
    setText('')
    setOpen(false)
  }
  return (
    <div className={cx('relative', className)}>
      <input
        ref={ref}
        value={text}
        autoFocus={autoFocus}
        placeholder={hint}
        aria-label={hint}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setHi((h) => Math.min(options.length - 1, h + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setHi((h) => Math.max(0, h - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(options[hi] ?? (text.trim() ? { name: text.trim() } : undefined))
          } else if (e.key === 'Escape') {
            setText('')
            ref.current?.blur()
          }
        }}
        className="h-7 w-full rounded-md border border-line bg-bg px-2 text-[13px] text-fg placeholder:text-faint outline-none focus:border-accent"
      />
      {open && options.length > 0 && (
        <div className="absolute left-0 right-0 top-8 z-30 max-h-64 overflow-auto rounded-md border border-line bg-panel shadow-xl" role="listbox">
          {options.map((o, i) => (
            <button
              key={o.personId ?? `new:${o.name}`}
              role="option"
              aria-selected={i === hi}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(o)
              }}
              className={cx('flex w-full items-center gap-2 px-2 py-1 text-left text-[13px]', i === hi ? 'bg-accent/30' : 'hover:bg-elev')}
            >
              {o.personId ? (
                <FaceThumb faceId={list.find((p) => p.id === o.personId)?.coverFaceId ?? null} size={20} />
              ) : (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-elev text-[11px] text-accent">+</span>
              )}
              <span className="flex-1 truncate">{o.personId ? o.name : t('people.parts.create', { name: o.name })}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Drop target for dragged people (merge by drag onto another person) and, with `onPhotos`, dragged photos. */
export function personDrop(onDrop: (personId: number) => void, onPhotos?: (photoIds: number[]) => void) {
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(PERSON_DRAG_TYPE) || (!!onPhotos && e.dataTransfer.types.includes(PHOTO_DRAG_TYPE))
  return {
    accepts,
    onDragOver: (e: DragEvent) => {
      if (accepts(e)) e.preventDefault()
    },
    onDrop: (e: DragEvent) => {
      const photos = onPhotos ? readPhotoDrag(e.dataTransfer) : []
      if (photos.length) {
        e.preventDefault()
        onPhotos!(photos)
        return
      }
      const raw = e.dataTransfer.getData(PERSON_DRAG_TYPE)
      if (!raw) return
      e.preventDefault()
      onDrop(Number(raw))
    }
  }
}

async function mergePair(s: MergeSuggestionDTO): Promise<void> {
  const ok = await native('dialog.confirm', {
    message: t('people.confirm.pairMessage', { a: s.a.name, b: s.b.name }),
    detail: t('people.confirm.pairDetail'),
    buttons: [t('people.confirm.keep', { name: s.a.name }), t('people.confirm.keep', { name: s.b.name }), t('common.cancel')]
  })
  if (ok !== 0 && ok !== 1) return
  const [into, from] = ok === 0 ? [s.a, s.b] : [s.b, s.a]
  await act(() => rpc('people.merge', { ids: [from.id], into: into.id }), t('people.toast.mergedInto', { name: into.name }))
}

/** "Possibly the same person" (FACE-09): merge, or dismiss for good. */
export function MergeSuggestions({ items, className }: { items: MergeSuggestionDTO[]; className?: string }) {
  if (!items.length) return null
  return (
    <section className={className}>
      <h2 className={cx('mb-2 flex items-center gap-1.5', HEADING)}>
        <Merge size={12} /> {t('people.parts.possiblySame', { count: items.length })}
      </h2>
      <div className="flex max-w-2xl flex-col gap-0.5">
        {items.map((s) => (
          <div key={`${s.a.id}:${s.b.id}`} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-elev/60">
            <button className="flex shrink-0 -space-x-2" onClick={() => openPerson(s.a)} aria-label={t('people.parts.open', { name: s.a.name })}>
              <FaceThumb faceId={s.a.coverFaceId} size={36} className="ring-2 ring-bg" />
              <FaceThumb faceId={s.b.coverFaceId} size={36} className="ring-2 ring-bg" />
            </button>
            <div className="min-w-0 flex-1 truncate text-[13px]">
              {tRich<ReactNode>('people.parts.pair', {
                a: (
                  <button className="hover:underline" onClick={() => openPerson(s.a)}>
                    {s.a.name}
                  </button>
                ),
                b: (
                  <button className="hover:underline" onClick={() => openPerson(s.b)}>
                    {s.b.name}
                  </button>
                ),
                muted: (chunks) => <span className="text-muted">{chunks}</span>
              }).map((part, i) => (
                <Fragment key={i}>{part}</Fragment>
              ))}
              <span className="ml-2 text-[11px] text-faint tabular">
                {t('people.parts.pairPhotos', { pct: pct(s.confidence), a: fmtCount(s.a.photoCount), b: fmtCount(s.b.photoCount) })}
              </span>
            </div>
            <Button size="sm" onClick={() => void mergePair(s)}>
              {t('people.parts.merge')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void act(() => rpc('people.dismissMerge', { a: s.a.id, b: s.b.id }), t('people.toast.staySeparate', { a: s.a.name, b: s.b.name }))}
            >
              {t('people.parts.notSame')}
            </Button>
          </div>
        ))}
      </div>
    </section>
  )
}
