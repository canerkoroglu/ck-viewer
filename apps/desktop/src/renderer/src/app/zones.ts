import { useApp } from '../stores/app'
import { focusSidebar } from '../components/Sidebar'

/** Keyboard panel focus (UI_UX §7): sidebar ↔ center ↔ inspector. */

type Zone = 'sidebar' | 'center' | 'inspector'

export function zoneOf(el: Element | null): Zone | null {
  if (!el) return null
  if (el.closest('#ck-sidebar')) return 'sidebar'
  if (el.closest('[data-zone="inspector"]')) return 'inspector'
  if (el.closest('[data-zone="center"]')) return 'center'
  return null
}

/** Tab cycles panels only from the sidebar tree, the photo grid/list, a panel root or the page itself. */
export function isZoneRoot(t: EventTarget | null): boolean {
  if (!(t instanceof Element) || t === document.body) return true
  return !!t.closest('#ck-sidebar, [role="grid"]') || t.matches('[data-zone]')
}

function focusZone(z: Zone): boolean {
  if (z === 'sidebar') return focusSidebar()
  const root = document.querySelector<HTMLElement>(`[data-zone="${z}"]`)
  if (!root) return false
  const target =
    (z === 'center' ? document.getElementById('ck-grid') : null) ??
    root.querySelector<HTMLElement>('[tabindex="0"], button:not([disabled]), input, select, textarea, [contenteditable]') ??
    root
  target.focus()
  return true
}

/** Tab / Mod+Alt+←/→: cycle keyboard focus between the visible panels (sidebar ↔ center ↔ inspector). */
export function cycleZone(dir: 1 | -1): void {
  const st = useApp.getState()
  const zones: Zone[] = [...(st.sidebar ? (['sidebar'] as const) : []), 'center', ...(st.inspector && st.nav.view === 'browse' ? (['inspector'] as const) : [])]
  const cur = zoneOf(document.activeElement) ?? 'center'
  const at = Math.max(0, zones.indexOf(cur))
  for (let k = 1; k <= zones.length; k++) if (focusZone(zones[(at + dir * k + zones.length * k) % zones.length])) return
}
