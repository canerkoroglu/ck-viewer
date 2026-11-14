import { create } from 'zustand'

/**
 * Cross-view hover sync (map ↔ grid): whichever surface the pointer is over publishes the photo id;
 * others highlight it. Kept out of the main app store so hover churn never re-renders the shell.
 */
interface HoverState {
  photoId: number | null
  /** Surface that set the hover, so it can skip highlighting itself. */
  origin: 'grid' | 'map' | 'strip' | null
}

export const useHover = create<HoverState>(() => ({ photoId: null, origin: null }))

export function setHoverPhoto(photoId: number | null, origin: HoverState['origin']): void {
  const cur = useHover.getState()
  if (cur.photoId === photoId && cur.origin === origin) return
  useHover.setState({ photoId, origin: photoId === null ? null : origin })
}

