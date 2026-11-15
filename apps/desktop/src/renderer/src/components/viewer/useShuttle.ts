import { useEffect, useMemo, type RefObject } from 'react'
import { shuttle } from '../../features/viewer/logic'

const FRAME_S = 1 / 30

export interface ShuttleControls {
  /** J / K / L: play backward faster, pause, play forward faster. */
  key(k: 'j' | 'k' | 'l'): void
  /** Pause and step one frame. */
  frame(dir: 1 | -1): void
  /** Cancel a reverse shuttle (when the photo changes). */
  reset(): void
}

/** Shuttle controls for whatever video `videoRef` points at; `reverse` is the running backward shuttle. */
function createShuttle(videoRef: RefObject<HTMLVideoElement | null>): ShuttleControls {
  let reverse: { raf: number; rate: number } | null = null
  const stopReverse = () => {
    if (!reverse) return
    cancelAnimationFrame(reverse.raf)
    reverse = null
  }
  const current = (v: HTMLVideoElement): number => {
    if (reverse) return reverse.rate
    return v.paused ? 0 : v.playbackRate
  }
  const apply = (v: HTMLVideoElement, rate: number) => {
    stopReverse()
    if (rate === 0) return v.pause()
    if (rate > 0) {
      v.playbackRate = rate
      // play() rejects when interrupted by pause() or a new source: nothing to do then.
      return void v.play().catch(() => undefined)
    }
    v.pause()
    let last = performance.now()
    const tick = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      v.currentTime = Math.max(0, v.currentTime + rate * dt)
      if (v.currentTime <= 0) return stopReverse()
      if (reverse) reverse.raf = requestAnimationFrame(tick)
    }
    reverse = { raf: requestAnimationFrame(tick), rate }
  }
  return {
    key: (k) => {
      const v = videoRef.current
      if (v) apply(v, shuttle(current(v), k))
    },
    frame: (dir) => {
      const v = videoRef.current
      if (!v) return
      apply(v, 0)
      v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + dir * FRAME_S))
    },
    reset: stopReverse
  }
}

/** J/K/L shuttle on a <video>: forward via playbackRate, backward by stepping currentTime per frame. */
export function useShuttle(videoRef: RefObject<HTMLVideoElement | null>): ShuttleControls {
  const ctl = useMemo(() => createShuttle(videoRef), [videoRef])
  useEffect(() => ctl.reset, [ctl])
  return ctl
}
