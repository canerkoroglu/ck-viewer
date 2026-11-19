import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Captions, Pause, Play, Repeat, Shuffle, X } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { t } from '@shared/i18n'
import { native } from '../../lib/rpc'
import { logged } from '../../lib/report'
import { isTypingTarget } from '../../lib/dom'
import { originalUrl, thumbUrl } from '../../lib/thumb'
import { fmtTaken } from '../../lib/format'
import { useApp } from '../../stores/app'
import { fitUrl } from './media'
import { cx } from '../../components/ui'
import { focusPhoto } from './actions'
import { useLatest } from './hooks'
import { nextPosition, shuffledOrder } from './logic'
import { cachedDetail } from './prefetch'
import { useUx, type SlideshowRun } from './store'

/** Slideshow (BRW-07, UI_UX §4.4): interval, shuffle, loop, crossfade/none, captions, auto-hiding controls. */

const FADE_MS = 700
const INTERVALS = [2, 3, 5, 8, 10, 15, 30]
const CHROME_HIDE_MS = 2500

function preload(d: PhotoDetailDTO | null): void {
  if (!d || d.mt === 'video') return
  const img = new Image()
  img.decoding = 'async'
  img.src = fitUrl(d)
}

interface Layer {
  key: number
  detail: PhotoDetailDTO
}

export function Slideshow({ run }: { run: SlideshowRun }) {
  const opts = useUx((s) => s.slideOpts)
  const setOpts = useUx((s) => s.setSlideOpts)
  const n = run.ids.length
  const [seed] = useState(() => (Date.now() & 0x7fffffff) | 1)
  const order = useMemo(() => (opts.shuffle ? shuffledOrder(n, seed, run.start) : null), [opts.shuffle, n, seed, run.start])
  const inverse = useMemo(() => {
    if (!order) return null
    const inv = new Int32Array(n)
    order.forEach((v, i) => (inv[v] = i))
    return inv
  }, [order, n])
  // `cur` indexes run.ids (stable across shuffle toggles); `pos` is its place in the play order.
  const [cur, setCur] = useState(run.start)
  const pos = inverse ? inverse[cur] : cur
  const curRef = useLatest(cur)
  const setPos = useCallback((p: number) => setCur(order ? order[p] : p), [order])
  const idAt = useCallback((p: number) => run.ids[order ? order[p] : p], [order, run.ids])

  const [playing, setPlaying] = useState(true)
  const [ended, setEnded] = useState(false)
  const [layers, setLayers] = useState<Layer[]>([])
  const [loadedKey, setLoadedKey] = useState(-1)
  const [chrome, setChrome] = useState(true)
  const keySeq = useRef(0)
  const hideTimer = useRef<number | undefined>(undefined)
  const wasFull = useRef<boolean | null>(null)
  const id = run.ids[cur]

  // Enter full screen for the show; restore on exit unless the window already was.
  useEffect(() => {
    wasFull.current = window.innerHeight >= screen.height - 1 && window.innerWidth >= screen.width - 1
    if (!wasFull.current) void native('window.fullscreen', { on: true }).catch(logged('slideshow.fullscreen'))
    return () => {
      if (!wasFull.current) void native('window.fullscreen', { on: false }).catch(logged('slideshow.fullscreen'))
    }
  }, [])

  const step = useCallback(
    (delta: number) => {
      const p = nextPosition(pos, delta, n, opts.loop)
      if (p === null) {
        if (delta > 0) {
          setPlaying(false)
          setEnded(true)
        }
        return
      }
      setEnded(false)
      setPos(p)
    },
    [pos, n, opts.loop, setPos]
  )
  const stepRef = useLatest(step)

  // Show the current photo as the new top layer (the previous one fades out below it).
  useEffect(() => {
    let live = true
    void cachedDetail(id).then((d) => {
      if (!live) return
      // Unreadable item (deleted meanwhile): skip it.
      if (!d) return void setTimeout(() => live && stepRef.current(1), 300)
      const key = ++keySeq.current
      setLayers((ls) => [...ls.slice(-1), { key, detail: d }])
    })
    return () => {
      live = false
    }
  }, [id, stepRef])

  // Pre-load the next photo in play order.
  useEffect(() => {
    const next = nextPosition(pos, 1, n, opts.loop)
    if (next !== null) void cachedDetail(idAt(next)).then(preload)
  }, [pos, n, opts.loop, idAt])

  const top = layers[layers.length - 1]
  const isVideo = top?.detail.mt === 'video' && !top.detail.off

  // Advance timer starts once the current photo has loaded; videos advance on `ended`.
  useEffect(() => {
    if (!playing || !top || top.detail.id !== id || loadedKey !== top.key || isVideo) return
    const timer = setTimeout(() => step(1), opts.interval * 1000)
    return () => clearTimeout(timer)
  }, [playing, top, id, loadedKey, isVideo, opts.interval, step])

  // Drop the faded-out layer after the transition.
  useEffect(() => {
    if (layers.length < 2 || loadedKey !== top?.key) return
    const timer = setTimeout(() => setLayers((ls) => ls.slice(-1)), opts.transition === 'crossfade' ? FADE_MS : 0)
    return () => clearTimeout(timer)
  }, [layers, loadedKey, top?.key, opts.transition])

  const close = useCallback(() => useUx.getState().set('slideshow', null), [])
  // Leave the app focused on the last photo shown.
  useEffect(() => () => void focusPhoto(run.ids[curRef.current]), [run.ids, curRef])

  // Controls auto-hide after a moment without mouse or key activity.
  const armHide = useCallback(() => {
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setChrome(false), CHROME_HIDE_MS)
  }, [])
  const poke = useCallback(() => {
    setChrome(true)
    armHide()
  }, [armHide])
  useEffect(() => {
    armHide()
    return () => window.clearTimeout(hideTimer.current)
  }, [armHide])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (st.palette || st.shortcuts || isTypingTarget(e.target)) return
      if (e.metaKey && e.key.length === 1 && e.key !== 's' && e.key !== 'S') return // leave app/menu shortcuts alone
      e.stopPropagation()
      const k = e.key
      if (k === 'Escape') {
        e.preventDefault()
        return close()
      }
      if (k === ' ' || k === 'k' || k === 'K') {
        e.preventDefault()
        if (ended) {
          setEnded(false)
          setPos(0)
        }
        setPlaying((p) => !p)
      } else if (k === 'ArrowRight' || k === 'ArrowDown') {
        e.preventDefault()
        step(1)
      } else if (k === 'ArrowLeft' || k === 'ArrowUp') {
        e.preventDefault()
        step(-1)
      } else if (k === 'c' || k === 'C') setOpts({ captions: !useUx.getState().slideOpts.captions })
      poke()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close, step, ended, poke, setOpts, setPos])
  const d = top?.detail
  const caption =
    d && [d.title || d.file?.name, fmtTaken(d.taken), d.location && [d.location.city, d.location.country].filter(Boolean).join(', ')].filter(Boolean)

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- full-screen show surface: click toggles play and mouse movement reveals the controls; Space / arrows / Esc do the same from the keyboard (window handler above)
    <div
      className={cx('fixed inset-0 z-50 bg-black text-white', !chrome && 'cursor-none')}
      role="dialog"
      aria-modal
      aria-label={t('viewer.slideshow.label')}
      onMouseMove={poke}
      onClick={(e) => e.target === e.currentTarget && setPlaying((p) => !p)}
    >
      {layers.map((l) => {
        const loaded = loadedKey >= l.key
        const video = l.detail.mt === 'video' && !l.detail.off
        const fade = opts.transition === 'crossfade'
        const style = { transition: fade ? `opacity ${FADE_MS}ms ease-out` : 'none' }
        const cls = cx('pointer-events-none absolute inset-0 h-full w-full object-contain', l === top ? (loaded ? 'opacity-100' : 'opacity-0') : 'opacity-100')
        return video ? (
          <video
            key={l.key}
            src={originalUrl(l.detail.id)}
            poster={thumbUrl(l.detail.id, 640, l.detail.tv)}
            autoPlay={playing}
            onCanPlay={() => setLoadedKey((k) => Math.max(k, l.key))}
            onEnded={() => playing && step(1)}
            className={cls}
            style={style}
          />
        ) : (
          <img
            key={l.key}
            src={fitUrl(l.detail)}
            alt={l.detail.title ?? l.detail.file?.name ?? ''}
            decoding="async"
            draggable={false}
            onLoad={() => setLoadedKey((k) => Math.max(k, l.key))}
            onError={() => setLoadedKey((k) => Math.max(k, l.key))}
            className={cls}
            style={style}
          />
        )
      })}

      {opts.captions && caption && caption.length > 0 && (
        <div className="pointer-events-none absolute bottom-20 left-8 max-w-[60%] drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
          <div className="text-[18px] font-medium">{caption[0]}</div>
          <div className="text-[13px] text-white/80">{caption.slice(1).join(' · ')}</div>
          {d?.caption && <div className="mt-1 text-[13px] text-white/80">{d.caption}</div>}
        </div>
      )}

      {ended && (
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[15px] text-white/80">
          {t('viewer.slideshow.ended')}{' '}
          <button className="underline" onClick={() => (setEnded(false), setPos(0), setPlaying(true))}>
            {t('viewer.slideshow.playAgain')}
          </button>
        </div>
      )}

      <div
        className={cx(
          'absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 bg-gradient-to-t from-black/80 to-transparent px-4 pb-4 pt-10 transition-opacity',
          chrome || !playing ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
        role="toolbar"
        aria-label={t('viewer.slideshow.controls')}
      >
        <span className="mr-2 text-[12px] text-white/60 tabular">
          {pos + 1} / {n}
        </span>
        <CtlButton label={t('viewer.slideshow.previous')} onClick={() => step(-1)}>
          <ChevronLeft size={18} />
        </CtlButton>
        <CtlButton label={playing ? t('viewer.slideshow.pause') : t('viewer.slideshow.play')} onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </CtlButton>
        <CtlButton label={t('viewer.slideshow.next')} onClick={() => step(1)}>
          <ChevronRight size={18} />
        </CtlButton>
        <div className="mx-2 h-5 w-px bg-white/20" />
        <label className="flex items-center gap-1 text-[12px] text-white/70">
          {t('viewer.slideshow.interval')}
          <select
            value={opts.interval}
            onChange={(e) => setOpts({ interval: Number(e.target.value) })}
            className="h-6 rounded border border-white/20 bg-black/60 px-1 text-[12px] text-white"
          >
            {INTERVALS.map((s) => (
              <option key={s} value={s}>
                {t('viewer.slideshow.seconds', { s })}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-[12px] text-white/70">
          {t('viewer.slideshow.transition')}
          <select
            value={opts.transition}
            onChange={(e) => setOpts({ transition: e.target.value === 'none' ? 'none' : 'crossfade' })}
            className="h-6 rounded border border-white/20 bg-black/60 px-1 text-[12px] text-white"
          >
            <option value="crossfade">{t('viewer.slideshow.crossfade')}</option>
            <option value="none">{t('common.none')}</option>
          </select>
        </label>
        <CtlButton label={t('viewer.slideshow.shuffle')} active={opts.shuffle} onClick={() => setOpts({ shuffle: !opts.shuffle })}>
          <Shuffle size={16} />
        </CtlButton>
        <CtlButton label={t('viewer.slideshow.loop')} active={opts.loop} onClick={() => setOpts({ loop: !opts.loop })}>
          <Repeat size={16} />
        </CtlButton>
        <CtlButton label={t('viewer.slideshow.captions')} active={opts.captions} onClick={() => setOpts({ captions: !opts.captions })}>
          <Captions size={16} />
        </CtlButton>
        <div className="mx-2 h-5 w-px bg-white/20" />
        <CtlButton label={t('viewer.slideshow.exit')} onClick={close}>
          <X size={18} />
        </CtlButton>
      </div>
    </div>
  )
}

function CtlButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cx(
        'flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15',
        active === undefined ? 'text-white' : active ? 'bg-white/20 text-white' : 'text-white/50'
      )}
    >
      {children}
    </button>
  )
}
