import type { PhotoDetailDTO } from '@shared/types'
import { cx } from '../ui'
import { LiveVideo, type LiveMotion } from '../../features/viewer/MediaParts'
import { CHECKER, type Rect } from './logic'
import { viewerOverlays } from './overlays'

/**
 * Progressive still: 640 px thumbnail → fit source → full resolution (only while wanted or already loaded),
 * rotated inside the displayed rectangle, with Live Photo motion and overlay plug-ins (unrotated only).
 */
export function StillImage(p: {
  rect: Rect
  rotation: number
  checker: boolean
  name: string
  thumb: string
  fitSrc: string | null
  hiSrc: string | null
  wantHi: boolean
  fitReady: boolean
  hiReady: boolean
  pixelated: boolean
  detail: PhotoDetailDTO | null
  live: LiveMotion
  onFitLoad: (src: string, img: HTMLImageElement) => void
  onHiLoad: (src: string, img: HTMLImageElement) => void
}) {
  const { rect, rotation, fitSrc, hiSrc, detail } = p
  const rotated = rotation % 180 !== 0
  const showHi = p.hiReady && p.wantHi
  const imageRendering = p.pixelated ? 'pixelated' : 'auto'
  return (
    <div className="absolute" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, ...(p.checker ? CHECKER : null) }}>
      <div
        className="absolute left-1/2 top-1/2"
        style={{
          width: rotated ? rect.h : rect.w,
          height: rotated ? rect.w : rect.h,
          transform: `translate(-50%, -50%) rotate(${rotation}deg)`
        }}
      >
        <img src={p.thumb} alt="" className={cx('absolute inset-0 h-full w-full object-contain', (p.fitReady || showHi) && 'opacity-0')} draggable={false} />
        {fitSrc && (
          <img
            key={fitSrc}
            src={fitSrc}
            alt={p.name}
            decoding="async"
            draggable={false}
            onLoad={(e) => p.onFitLoad(fitSrc, e.currentTarget)}
            className={cx('absolute inset-0 h-full w-full object-contain', p.fitReady && !showHi ? 'opacity-100' : 'opacity-0')}
            style={{ imageRendering }}
          />
        )}
        {hiSrc && (p.wantHi || p.hiReady) && (
          <img
            key={hiSrc}
            src={hiSrc}
            alt=""
            decoding="async"
            draggable={false}
            onLoad={(e) => p.onHiLoad(hiSrc, e.currentTarget)}
            className={cx('absolute inset-0 h-full w-full object-contain', showHi ? 'opacity-100' : 'opacity-0')}
            style={{ imageRendering }}
          />
        )}
        <LiveVideo m={p.live} />
      </div>
      {detail && rotation === 0 && viewerOverlays().map((O, i) => <O key={i} detail={detail} rect={{ x: 0, y: 0, w: rect.w, h: rect.h }} />)}
    </div>
  )
}
