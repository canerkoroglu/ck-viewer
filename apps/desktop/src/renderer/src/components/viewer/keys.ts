/**
 * Viewer key map (pure). App.tsx's global handler applies rating/label/flag keys first; the viewer maps the rest
 * to commands. Lower-cased letters are compared with Shift explicitly so Caps Lock (auto-advance mode) doesn't
 * flip their meaning.
 */

export type ViewerCommand =
  | 'fit'
  | 'fullscreen'
  | 'advance'
  | 'next'
  | 'prev'
  | 'first'
  | 'last'
  | 'close'
  | 'toggle-zoom'
  | 'info'
  | 'strip'
  | 'rotate-cw'
  | 'rotate-ccw'
  | 'bg-next'
  | 'bg-prev'
  | 'loupe-toggle'
  | 'loupe-hold'
  | 'minimap'

export interface ViewerKey {
  key: string
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  repeat: boolean
  /** Caps Lock on: culling keys auto-advance even when the setting is off. */
  capsLock: boolean
}

/** Keys that rate/label/flag in App.tsx's global handler (UI_UX §7) and trigger auto-advance. */
const CULL_KEY = /^[0-9^pPxXuU]$/

/** Commands whose key must not reach the browser default (scrolling, focus moves, menu). */
export const PREVENT_DEFAULT: Partial<Record<ViewerCommand, true>> = { fit: true, fullscreen: true, next: true, prev: true, info: true }

export function viewerKeyCommand(e: ViewerKey, o: { isVideo: boolean; autoAdvance: boolean; isMac: boolean }): ViewerCommand | null {
  // Mod+=/- arrive as menu commands; Mod+Ctrl+F is bound by the View menu's togglefullscreen role.
  if (e.metaKey || e.ctrlKey) return e.key === '0' ? 'fit' : null
  // F11 on macOS isn't covered by the menu role (which binds ⌃⌘F there).
  if (e.key === 'F11' && o.isMac) return 'fullscreen'
  if (e.altKey) return null
  // App.tsx applies the rating synchronously to the current photo; the viewer advances afterwards.
  if (CULL_KEY.test(e.key)) return o.autoAdvance || e.capsLock ? 'advance' : null
  const k = e.key.toLowerCase()
  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return 'next'
    case 'ArrowLeft':
    case 'ArrowUp':
      return 'prev'
    case 'Escape':
      return 'close'
    case 'Tab':
      return 'info'
    case 'Home':
      return 'first'
    case 'End':
      return 'last'
  }
  if (k === 'z') return 'toggle-zoom'
  if (k === 'f') return e.shiftKey ? null : 'strip'
  if (k === 'r') return e.shiftKey ? 'rotate-ccw' : 'rotate-cw'
  if (k === 'b') return e.shiftKey ? 'bg-prev' : 'bg-next'
  if (k === 'm' && !e.shiftKey) return 'minimap'
  // Hold L = loupe while held; Shift+L toggles it.
  if (k === 'l' && !o.isVideo) return e.shiftKey ? 'loupe-toggle' : e.repeat ? null : 'loupe-hold'
  return null
}

export type VideoCommand = 'j' | 'k' | 'l' | 'frame-back' | 'frame-forward'

/** J/K/L shuttle and , / . frame step on a video (taken before App.tsx sees '.' = favorite). */
export function videoKeyCommand(e: Pick<ViewerKey, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): VideoCommand | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  const k = e.key.toLowerCase()
  if (k === 'j' || k === 'k' || k === 'l') return k
  if (e.key === ',') return 'frame-back'
  if (e.key === '.') return 'frame-forward'
  return null
}
