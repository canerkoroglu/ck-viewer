/** Theme (UI_UX §6): dark (default), light, or follow the OS. A device preference, so it lives in localStorage. */

export type ThemeMode = 'dark' | 'light' | 'system'
const KEY = 'ck.theme'
let media: MediaQueryList | null = null

export function themeMode(): ThemeMode {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'system' ? v : 'dark'
}

function apply(mode: ThemeMode): void {
  const light = mode === 'light' || (mode === 'system' && !!media?.matches)
  const html = document.documentElement
  html.classList.toggle('light', light)
  html.classList.toggle('dark', !light)
}

export function setThemeMode(mode: ThemeMode): void {
  localStorage.setItem(KEY, mode)
  apply(mode)
}

/** Apply the saved theme and follow OS changes while in System mode. */
export function initTheme(): void {
  media = window.matchMedia('(prefers-color-scheme: light)')
  media.addEventListener('change', () => themeMode() === 'system' && apply('system'))
  apply(themeMode())
}
