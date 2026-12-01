import { useEffect, useRef, useState, type MouseEvent, type WheelEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { t } from '@shared/i18n'
import { tiles, useTilesVersion } from '../lib/tiles'
import { thumbUrl } from '../lib/thumb'
import { native, rpc } from '../lib/rpc'
import { logged } from '../lib/report'
import { selectionCount, useApp } from '../stores/app'
import { usePhotoDetail } from './Inspector'
import { cx } from './ui'
import { nextInfoMode, stepCounter, zoomStep, type InfoMode } from '../features/viewer/logic'
import { useUx, zoomBus } from '../features/viewer/store'
import { toggleFullscreen } from '../features/viewer/actions'
import { rotatePhoto } from '../lib/actions'
import { fitUrl, hiResUrl } from '../features/viewer/media'
import { LiveButton, LoadingIndicator, VideoPlayer, useLiveMotion } from '../features/viewer/MediaParts'
import { warmAround } from '../features/viewer/prefetch'
import { stepFocus, stepNeighbors, useSelectionSteps } from '../features/viewer/steps'
import { useLatest, useStoredState } from '../features/viewer/hooks'
import {
  STAGE_BG,
  fillScale,
  nextBackground,
  parseBackground,
  parseInfoMode,
  parseLoupeZoom,
  rawBadge,
  stepLoupeZoom,
  type Point,
  type Zoom
} from './viewer/logic'
import type { ViewerCommand } from './viewer/keys'
import { useShuttle } from './viewer/useShuttle'
import { useViewerKeys } from './viewer/useViewerKeys'
import { useZoomPan } from './viewer/useZoomPan'
import { StillImage } from './viewer/StillImage'
import { Loupe } from './viewer/Loupe'
import { InfoOverlay } from './viewer/InfoOverlay'
import { Filmstrip } from './viewer/Filmstrip'
import { ViewerToolbar } from './viewer/ViewerToolbar'
import { ViewerMiniMap } from '../features/map/ViewerMiniMap'

export { registerViewerOverlay, type ViewerOverlayProps } from './viewer/overlays'

/**
 * Full-window viewer (BRW-05, UI_UX §4.4): progressive load (thumb → fit source → full resolution when zoomed past
 * fit or using the loupe), wheel zoom at cursor, drag pan, zoom presets, loupe (hold L / toggle, 100–400 %),
 * background styles, direction-aware pre-loading, filmstrip, info overlay cycle (none → basic → EXIF), auto-advance
 * after rating, stepping through the selection when 2+ are selected, video J/K/L shuttle + frame step with proxy
 * playback, Live Photo motion, GPS mini-map (M). Overlays (face boxes, focus check) plug in via `registerViewerOverlay`.
 *
 * Key routing: App.tsx's global handler applies rating/label/flag keys (and returns early while the viewer is
 * open); `useViewerKeys` handles navigation/zoom keys and the video shuttle.
 */

const INFO_KEY = 'ck.viewer.info'
const BG_KEY = 'ck.viewer.bg'
const LOUPE_KEY = 'ck.viewer.loupe'
const MINIMAP_KEY = 'ck.viewer.minimap'
const parseFlag = (raw: string): boolean | null => (raw === 'true' ? true : raw === 'false' ? false : null)

const ZOOM_PRESETS = [0.5, 1, 2, 4]

export function Viewer() {
  const focusIndex = useApp((s) => s.focusIndex)
  const total = useApp((s) => s.total)
  const multi = useApp((s) => selectionCount(s) >= 2)
  useTilesVersion()
  const tile = tiles.get(focusIndex)
  const tileId = tile?.id ?? null
  const { detail: fetched } = usePhotoDetail(tileId)
  const detail = fetched && fetched.id === tileId ? fetched : null
  const steps = useSelectionSteps()
  const stageRef = useRef<HTMLDivElement>(null)
  const view = useZoomPan(stageRef, tileId, { w: detail?.w ?? tile?.w ?? 1, h: detail?.h ?? tile?.h ?? 1 })
  const [fitLoaded, setFitLoaded] = useState<string | null>(null)
  const [hiLoaded, setHiLoaded] = useState<string | null>(null)
  const [info, setInfo] = useStoredState<InfoMode>(INFO_KEY, parseInfoMode, 'basic', String)
  const [bg, setBg] = useStoredState(BG_KEY, parseBackground, 'black', String)
  const [loupeZoom, setLoupeZoom] = useStoredState(LOUPE_KEY, parseLoupeZoom, 2, String)
  const [loupeOn, setLoupeOn] = useState(false)
  const [loupeHeld, setLoupeHeld] = useState(false)
  const [mouse, setMouse] = useState<Point | null>(null)
  const [strip, setStrip] = useState(true)
  // Off by default: showing the map fetches tiles around the photo's location.
  const [miniMap, setMiniMap] = useStoredState(MINIMAP_KEY, parseFlag, false, String)
  // The previous photo's location stays until the next detail arrives, so stepping moves the pin without flicker.
  const shownLocation = fetched?.location ?? null
  const videoRef = useRef<HTMLVideoElement>(null)
  const lastIndex = useRef(focusIndex)
  const travel = useRef<1 | -1>(1)
  const focusRef = useLatest(focusIndex)
  const shuttle = useShuttle(videoRef)
  const live = useLiveMotion(detail)
  const isVideo = tile?.mt === 'video'

  // Per photo: stop a reverse shuttle, note the travel direction, load the neighbourhood, record the view.
  useEffect(() => {
    shuttle.reset()
    const i = focusRef.current
    if (i !== lastIndex.current) travel.current = i > lastIndex.current ? 1 : -1
    lastIndex.current = i
    tiles.ensure(i - 10, i + 10)
    if (tileId !== null) void rpc('photo.markViewed', { id: tileId }).catch(logged('viewer.markViewed'))
  }, [tileId, shuttle, focusRef])

  const { zoom, scale, fitScale, nw, nh, rect, rotation, zoomCentered } = view
  const fitSrc = detail ? fitUrl(detail) : null
  const hiSrc = detail ? hiResUrl(detail) : null
  const loupe = (loupeOn || loupeHeld) && !isVideo && rotation === 0 && !!detail
  // Swap to full resolution once the image is shown larger than fit (or the loupe needs the pixels).
  const wantHi = !!hiSrc && (loupe || (zoom !== 'fit' && scale > fitScale * 1.02))
  const hiReady = !!hiSrc && hiLoaded === hiSrc
  const fitReady = !!fitSrc && fitLoaded === fitSrc

  // Warm what the next steps will show at fit (and the next full-resolution source while zoomed in).
  useEffect(() => {
    if (tileId === null) return
    const next = stepNeighbors(travel.current)
    warmAround(focusRef.current, next, wantHi ? (next[0] ?? null) : null)
  }, [tileId, wantHi, focusRef])

  // View menu Mod+= / Mod+- (routed by the viewer feature) and Mod+0; compare handles its own when on top.
  useEffect(
    () =>
      zoomBus.on((z) => {
        if (useUx.getState().compare) return
        zoomCentered(z === 'fit' ? 'fit' : zoomStep(scale, z))
      }),
    [scale, zoomCentered]
  )

  const zoomPresets = async () => {
    const fill = fillScale(view.box, nw, nh)
    const near = (z: number) => zoom !== 'fit' && Math.abs(scale - z) < 0.001
    const r = await native('menu.popup', {
      items: [
        { id: 'fit', label: t('shell.viewer.fit'), type: 'checkbox', checked: zoom === 'fit', accelerator: 'CmdOrCtrl+0' },
        { id: 'fill', label: t('shell.viewer.fill'), type: 'checkbox', checked: near(fill) },
        { type: 'separator' },
        ...ZOOM_PRESETS.map((z) => ({ id: String(z), label: t('shell.viewer.percent', { n: z * 100 }), type: 'checkbox' as const, checked: near(z) }))
      ]
    })
    const next: Zoom | null = r === 'fit' ? 'fit' : r === 'fill' ? fill : r ? Number(r) : null
    if (next !== null) zoomCentered(next)
  }

  const run = (cmd: ViewerCommand): void => {
    switch (cmd) {
      case 'fit':
        return zoomCentered('fit')
      case 'fullscreen':
        return toggleFullscreen()
      case 'advance':
        // App.tsx applies the rating synchronously to the current photo; advance afterwards.
        return void setTimeout(() => stepFocus(1), 0)
      case 'next':
        return stepFocus(1)
      case 'prev':
        return stepFocus(-1)
      case 'first':
        return stepFocus(-1e9)
      case 'last':
        return stepFocus(1e9)
      case 'close':
        return useApp.getState().set('viewerOpen', false)
      case 'toggle-zoom':
        return view.toggleZoom()
      case 'info':
        return setInfo(nextInfoMode)
      case 'strip':
        return setStrip((v) => !v)
      // Stills: Photo › Rotate (kept in the catalog, undoable); videos only turn in this view.
      case 'rotate-cw':
        if (!isVideo && tileId !== null) return rotatePhoto(tileId, 90)
        return view.setRotation((r) => (r + 90) % 360)
      case 'rotate-ccw':
        if (!isVideo && tileId !== null) return rotatePhoto(tileId, -90)
        return view.setRotation((r) => (r + 270) % 360)
      case 'bg-next':
        return setBg((b) => nextBackground(b, 1))
      case 'bg-prev':
        return setBg((b) => nextBackground(b, -1))
      case 'loupe-toggle':
        return setLoupeOn((v) => !v)
      case 'loupe-hold':
        return setLoupeHeld(true)
      case 'minimap':
        return setMiniMap((v) => !v)
    }
  }
  useViewerKeys({ isVideo, videoRef, shuttle, run, onLoupeRelease: () => setLoupeHeld(false) })

  // A modal: keys must reach the viewer's window handlers, not a widget focused behind it (the sidebar tree takes
  // arrows and letters), e.g. after photos were dropped onto a sidebar person. Focus goes back there on close.
  const rootRef = useRef<HTMLDivElement>(null)
  const shown = tileId !== null
  useEffect(() => {
    const root = rootRef.current
    if (!shown || !root || root.contains(document.activeElement)) return
    const before = document.activeElement
    root.focus({ preventScroll: true })
    return () => {
      const lost = !document.activeElement || document.activeElement === document.body || root.contains(document.activeElement)
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [shown])

  const onWheel = (e: WheelEvent) => {
    // Over the loupe the wheel adjusts its magnification instead of the zoom.
    if (loupe) return setLoupeZoom((z) => stepLoupeZoom(z, e.deltaY))
    view.wheelAt(e.clientX, e.clientY, e.deltaY)
  }
  const onMove = (e: MouseEvent) => {
    const r = stageRef.current?.getBoundingClientRect()
    if (r && loupe) setMouse({ x: e.clientX - r.left, y: e.clientY - r.top })
    view.dragTo(e)
  }
  const onFitLoad = (src: string, im: HTMLImageElement) => {
    setFitLoaded(src)
    if (detail?.nativeViewable) view.setNatural({ w: im.naturalWidth, h: im.naturalHeight }, true)
    else if (detail?.w && detail.h) view.setNatural({ w: detail.w, h: detail.h }, true)
  }
  const onHiLoad = (src: string, im: HTMLImageElement) => {
    setHiLoaded(src)
    if (!detail?.w || !detail.h) view.setNatural({ w: im.naturalWidth, h: im.naturalHeight }, false)
  }

  if (!tile) return null
  const thumb = thumbUrl(tile.id, 640, tile.tv)
  const navClass = cx('absolute top-0 flex w-16 items-center justify-center text-white/0 hover:text-white/80', isVideo ? 'h-[calc(100%-56px)]' : 'h-full')
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="fixed inset-0 z-40 flex flex-col bg-black text-white outline-none"
      role="dialog"
      aria-label={t('shell.viewer.label')}
    >
      <ViewerToolbar
        name={tile.name}
        counter={stepCounter(steps, focusIndex, total)}
        badge={rawBadge(detail)}
        rating={detail?.rating ?? tile.rating}
        still={!isVideo}
        zoomLabel={zoom === 'fit' ? t('shell.viewer.fit') : t('shell.viewer.percent', { n: Math.round(scale * 100) })}
        onZoomPresets={() => void zoomPresets()}
        loupeZoom={loupeZoom}
        loupeOn={loupeOn}
        onToggleLoupe={() => setLoupeOn((v) => !v)}
        bg={bg}
        onNextBg={() => setBg((b) => nextBackground(b, 1))}
        info={info}
        onNextInfo={() => setInfo(nextInfoMode(info))}
        miniMap={miniMap}
        located={!!detail?.location}
        onToggleMiniMap={() => setMiniMap((v) => !v)}
      />
      <div
        ref={stageRef}
        className={cx('relative min-h-0 flex-1 overflow-hidden', loupe ? 'cursor-none' : zoom !== 'fit' && 'cursor-grab')}
        style={STAGE_BG[bg]}
        onWheel={isVideo ? undefined : onWheel}
        onMouseDown={(e) => view.startDrag(e)}
        onMouseMove={onMove}
        onMouseUp={() => view.endDrag()}
        onMouseLeave={() => {
          view.endDrag()
          setMouse(null)
        }}
        onDoubleClick={() => !isVideo && view.toggleZoom()}
      >
        {isVideo && detail ? (
          <VideoPlayer detail={detail} poster={thumb} autoPlay videoRef={videoRef} label={t('shell.viewer.videoLabel', { name: tile.name })} />
        ) : (
          <StillImage
            rect={rect}
            rotation={rotation}
            checker={bg === 'checker'}
            name={tile.name}
            thumb={thumb}
            fitSrc={fitSrc}
            hiSrc={hiSrc}
            wantHi={wantHi}
            fitReady={fitReady}
            hiReady={hiReady}
            pixelated={scale > 2}
            detail={detail}
            live={live}
            onFitLoad={onFitLoad}
            onHiLoad={onHiLoad}
          />
        )}
        {loupe && mouse && <Loupe mouse={mouse} rect={rect} nw={nw} nh={nh} zoom={loupeZoom} src={(hiReady && hiSrc) || (fitReady && fitSrc) || thumb} />}
        <button aria-label={t('shell.viewer.previous')} onClick={() => stepFocus(-1)} className={cx(navClass, 'left-0')}>
          <ChevronLeft size={32} />
        </button>
        <button aria-label={t('shell.viewer.next')} onClick={() => stepFocus(1)} className={cx(navClass, 'right-0')}>
          <ChevronRight size={32} />
        </button>
        {!isVideo && live.live && (
          <div className="absolute left-3 top-3">
            <LiveButton m={live} />
          </div>
        )}
        {!isVideo && <LoadingIndicator active={!fitReady || (wantHi && !hiReady)} className="absolute left-1/2 top-3 -translate-x-1/2" />}
        {zoom !== 'fit' && <div className="absolute bottom-3 left-3 rounded bg-black/60 px-2 py-0.5 text-xs tabular">{Math.round(scale * 100)}%</div>}
        {info !== 'none' && detail && <InfoOverlay detail={detail} mode={info} raised={isVideo} />}
        {miniMap && <ViewerMiniMap location={shownLocation} photoId={tileId} />}
      </div>
      {strip && <Filmstrip index={focusIndex} total={total} keepSelection={multi} />}
    </div>
  )
}
