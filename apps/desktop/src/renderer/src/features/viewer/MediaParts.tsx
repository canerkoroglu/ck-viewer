import { useEffect, useRef, useState, type RefObject } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import type { PhotoDetailDTO } from '@shared/types'
import { native } from '../../lib/rpc'
import { toastError } from '../../lib/report'
import { thumbUrl } from '../../lib/thumb'
import { tiles, useTilesVersion } from '../../lib/tiles'
import { usePhotoDetail } from '../../components/Inspector'
import { fmtTaken } from '../../lib/format'
import { cx } from '../../components/ui'
import { fitUrl, liveUrl, usePlayable, videoUrl } from './media'
import { useResetOnChange } from './hooks'
import { t } from '@shared/i18n'

/** Media building blocks shared by the viewer, Quick Look and the browse preview pane. */

const INDICATOR_DELAY_MS = 150

/** Spinner + label, shown only when `active` lasts longer than 150 ms (fast loads don't flicker). */
export function LoadingIndicator({ active, label = t('viewer.media.loadingFull'), className }: { active: boolean; label?: string; className?: string }) {
  const [shown, setShown] = useState(false)
  useResetOnChange(active, () => setShown(false))
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setShown(true), INDICATOR_DELAY_MS)
    return () => clearTimeout(timer)
  }, [active])
  if (!shown) return null
  return (
    <div
      role="status"
      className={cx('pointer-events-none flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-[11px] text-white backdrop-blur', className)}
    >
      <Loader2 size={12} className="animate-spin" />
      {label}
    </div>
  )
}

function OpenDefaultButton({ id }: { id: number }) {
  return (
    <button
      onClick={() => void native('shell.openDefault', { id }).catch((e: unknown) => toastError(e, 'media.openDefault'))}
      className="flex items-center gap-1.5 rounded-md bg-white/15 px-3 py-1 hover:bg-white/25"
    >
      <ExternalLink size={13} /> {t('viewer.media.openDefault')}
    </button>
  )
}

/**
 * Video with the media slice's playback rules: native streams play directly, proxies show
 * "Preparing playable copy…" with progress until the transcode is ready, unsupported formats offer the default app.
 */
export function VideoPlayer({
  detail,
  poster,
  autoPlay,
  muted,
  videoRef,
  className,
  label
}: {
  detail: PhotoDetailDTO
  poster: string
  autoPlay: boolean
  muted?: boolean
  videoRef?: RefObject<HTMLVideoElement | null>
  className?: string
  label?: string
}) {
  const proxy = detail.playable === 'proxy'
  const status = usePlayable(detail.id, 'media', proxy && !detail.off)
  const src = videoUrl(detail)
  if (!src)
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[13px] text-white/80">
        <img src={poster} alt="" className="max-h-[50%] max-w-[60%] rounded object-contain opacity-60" draggable={false} />
        <div>{detail.off ? t('viewer.media.offline') : t('viewer.media.unplayable')}</div>
        {!detail.off && <OpenDefaultButton id={detail.id} />}
      </div>
    )
  if (proxy && !status.ready)
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[13px] text-white/80">
        <img src={poster} alt="" className="max-h-[60%] max-w-[70%] rounded object-contain opacity-50" draggable={false} />
        {status.state === 'failed' || status.state === 'unsupported' ? (
          <>
            <div className="text-err">{status.error ? t('viewer.media.prepareFailedError', { error: status.error }) : t('viewer.media.prepareFailed')}</div>
            <OpenDefaultButton id={detail.id} />
          </>
        ) : (
          <div role="status" className="flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" />
            {status.progress !== null ? t('viewer.media.preparingProgress', { percent: Math.round(status.progress * 100) }) : t('viewer.media.preparing')}
          </div>
        )}
      </div>
    )
  return (
    <video
      ref={videoRef}
      key={`${detail.id}:${src}`}
      src={src}
      poster={poster}
      controls
      autoPlay={autoPlay}
      muted={muted}
      aria-label={label ?? detail.file?.name ?? t('viewer.media.video')}
      className={className ?? 'absolute inset-0 m-auto max-h-full max-w-full'}
    />
  )
}

/**
 * Live Photo motion over the still: the LIVE button plays it muted while held (press-and-hold) or once through on a
 * click. Proxies are prepared on first use.
 */
export interface LiveMotion {
  /** The photo has Live Photo motion (and its original is online). */
  live: boolean
  playing: boolean
  preparing: boolean
  failed: boolean
  press(): void
  release(): void
  stop(): void
  src: string
}

export function useLiveMotion(detail: PhotoDetailDTO | null): LiveMotion {
  const [want, setWant] = useState(false)
  const [armed, setArmed] = useState(false)
  const pressedAt = useRef(0)
  useResetOnChange(detail?.id, () => {
    setWant(false)
    setArmed(false)
  })
  const live = !!detail?.live && !detail.off
  const status = usePlayable(detail?.id ?? null, 'live', live && armed)
  return {
    live,
    playing: want && status.ready,
    preparing: want && !status.ready && status.state !== 'failed' && status.state !== 'unsupported',
    failed: status.state === 'failed' || status.state === 'unsupported',
    press: () => {
      pressedAt.current = performance.now()
      setArmed(true)
      setWant(true)
    },
    release: () => {
      // A short click plays through to the end; holding plays only while pressed.
      if (performance.now() - pressedAt.current > 300) setWant(false)
    },
    stop: () => setWant(false),
    src: detail ? liveUrl(detail.id) : ''
  }
}

export function LiveButton({ m, className }: { m: LiveMotion; className?: string }) {
  if (!m.live) return null
  return (
    <button
      aria-label={t('viewer.media.playLive')}
      title={m.failed ? t('viewer.media.liveUnavailable') : t('viewer.media.playLiveTitle')}
      disabled={m.failed}
      onPointerDown={(e) => (e.stopPropagation(), m.press())}
      onPointerUp={m.release}
      onPointerLeave={m.release}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cx(
        'flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-widest',
        m.playing ? 'bg-white text-black' : 'bg-black/55 text-white hover:bg-black/75',
        m.failed && 'opacity-40',
        className
      )}
    >
      {m.preparing ? <Loader2 size={10} className="animate-spin" /> : <span className="h-2 w-2 rounded-full border border-current" />}
      LIVE
    </button>
  )
}

/** The motion clip itself, placed over the still (parent positions it). */
export function LiveVideo({ m, className }: { m: LiveMotion; className?: string }) {
  if (!m.playing) return null
  return (
    <video
      key={m.src}
      src={m.src}
      muted
      autoPlay
      playsInline
      onEnded={m.stop}
      onError={m.stop}
      className={cx('pointer-events-none absolute inset-0 h-full w-full object-contain', className)}
    />
  )
}

/**
 * Large preview of a query index: 640 px thumbnail → fit source (progressive, with the delayed loading indicator),
 * video playback and Live Photo motion. Used by Quick Look and the browse preview pane / filmstrip mode.
 */
export function PhotoPreview({ index, autoPlay, onOpen, caption = true }: { index: number; autoPlay: boolean; onOpen?: () => void; caption?: boolean }) {
  useTilesVersion()
  const tile = tiles.get(index)
  const { detail } = usePhotoDetail(tile?.id ?? null)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const m = useLiveMotion(detail && detail.id === tile?.id ? detail : null)
  if (!tile) return <div className="h-full w-full" />
  const thumb = thumbUrl(tile.id, 640, tile.tv)
  const d = detail && detail.id === tile.id ? detail : null
  const src = d ? fitUrl(d) : null
  const isVideo = tile.mt === 'video'
  return (
    <div className="relative h-full w-full overflow-hidden" onDoubleClick={onOpen}>
      {isVideo && d ? (
        <VideoPlayer detail={d} poster={thumb} autoPlay={autoPlay} muted={!autoPlay} />
      ) : (
        <>
          <img src={thumb} alt="" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
          {src && (
            <img
              key={src}
              src={src}
              alt={tile.name}
              decoding="async"
              draggable={false}
              onLoad={() => setLoadedSrc(src)}
              className={cx('absolute inset-0 h-full w-full object-contain', loadedSrc === src ? 'opacity-100' : 'opacity-0')}
            />
          )}
          <LiveVideo m={m} />
          <div className="absolute left-2 top-2 flex items-center gap-2">
            <LiveButton m={m} />
          </div>
          <LoadingIndicator active={!src || loadedSrc !== src} className="absolute bottom-2 left-1/2 -translate-x-1/2" />
        </>
      )}
      {caption && (
        <div className="pointer-events-none absolute right-2 top-2 max-w-[60%] truncate rounded bg-black/55 px-2 py-0.5 text-[11px] text-white">
          {tile.name}
          {tile.taken ? ` · ${fmtTaken(tile.taken, false)}` : ''}
        </div>
      )}
    </div>
  )
}
