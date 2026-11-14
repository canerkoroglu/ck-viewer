import { createRoot } from 'react-dom/client'
import { useApp } from '../../stores/app'
import { CommandPalette } from './Palette'
import { ShortcutSheet } from './ShortcutSheet'
import { Slideshow } from './Slideshow'
import { Compare } from './Compare'
import { useUx } from './store'

/** App-level overlays owned by the browsing-UX slice: slideshow, compare, command palette, shortcut sheet. */
export function Overlays() {
  const palette = useApp((s) => s.palette)
  const shortcuts = useApp((s) => s.shortcuts)
  const slideshow = useUx((s) => s.slideshow)
  const compare = useUx((s) => s.compare)
  return (
    <>
      {compare && <Compare ids={compare} />}
      {slideshow && <Slideshow run={slideshow} />}
      {shortcuts && <ShortcutSheet />}
      {palette && <CommandPalette />}
    </>
  )
}

let mounted = false
/**
 * The shell has no overlay slot, so overlays render in their own React root after #root (same Zustand stores;
 * stacks above the viewer). Called once from the feature's init().
 */
export function mountOverlays(): void {
  if (mounted || typeof document === 'undefined') return
  mounted = true
  const el = document.createElement('div')
  el.id = 'ck-overlays'
  document.body.appendChild(el)
  createRoot(el).render(<Overlays />)
}
