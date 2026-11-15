import { useEffect, type RefObject } from 'react'
import { isMac } from '../../lib/rpc'
import { isTypingTarget } from '../../lib/dom'
import { useApp } from '../../stores/app'
import { viewerPrefs } from '../../features/viewer/store'
import { useLatest } from '../../features/viewer/hooks'
import { PREVENT_DEFAULT, videoKeyCommand, viewerKeyCommand, type ViewerCommand } from './keys'
import type { ShuttleControls } from './useShuttle'

/**
 * Viewer keyboard routing. Video keys that collide with App.tsx's global handler ('.' = favorite) are taken in
 * the capture phase and stopped, so nothing fires twice; the rest listen in the bubble phase. `run` always sees
 * the latest render's state.
 */
export function useViewerKeys(o: {
  isVideo: boolean
  videoRef: RefObject<HTMLVideoElement | null>
  shuttle: ShuttleControls
  run: (cmd: ViewerCommand) => void
  /** L released (or the window lost focus): end a held loupe. */
  onLoupeRelease: () => void
}): void {
  const { isVideo, videoRef, shuttle } = o
  const latest = useLatest(o)

  useEffect(() => {
    if (!isVideo) return
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (!videoRef.current || st.palette || st.shortcuts || isTypingTarget(e.target)) return
      const cmd = videoKeyCommand(e)
      if (!cmd) return
      if (cmd === 'frame-back') shuttle.frame(-1)
      else if (cmd === 'frame-forward') shuttle.frame(1)
      else shuttle.key(cmd)
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isVideo, videoRef, shuttle])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useApp.getState()
      if (st.palette || st.shortcuts || st.goto || isTypingTarget(e.target)) return
      const cmd = viewerKeyCommand(
        {
          key: e.key,
          shiftKey: e.shiftKey,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          repeat: e.repeat,
          capsLock: e.getModifierState('CapsLock')
        },
        { isVideo: latest.current.isVideo, autoAdvance: viewerPrefs.autoAdvance, isMac }
      )
      if (!cmd) return
      if (PREVENT_DEFAULT[cmd]) e.preventDefault()
      latest.current.run(cmd)
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'l') latest.current.onLoupeRelease()
    }
    const onBlur = () => latest.current.onLoupeRelease()
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [latest])
}
