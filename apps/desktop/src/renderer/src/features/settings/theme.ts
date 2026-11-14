import { native } from '../../lib/rpc'

/**
 * Theme (UI_UX §6): dark (default), light, or follow macOS live; accent colour from System Settings or an override.
 * Device preferences, so they live in localStorage. The native appearance (window chrome, `prefers-color-scheme`)
 * follows through main's `app.setTheme`.
 */

export type ThemeMode = 'dark' | 'light' | 'system'
const KEY = 'ck.theme'
const ACCENT_KEY = 'ck.accent'
let media: MediaQueryList | null = null
let systemAccent: string | null = null

/** Override swatches (macOS accent palette); `system` follows System Settings › Appearance › Accent colour. */
export const ACCENT_PRESETS: { id: string; name: string }[] = [
  { id: '#0a84ff', name: 'Blue' },
  { id: '#bf5af2', name: 'Purple' },
  { id: '#ff375f', name: 'Pink' },
  { id: '#ff453a', name: 'Red' },
  { id: '#ff9f0a', name: 'Orange' },
  { id: '#ffd60a', name: 'Yellow' },
  { id: '#30d158', name: 'Green' },
  { id: '#8e8e93', name: 'Graphite' }
]
const DEFAULT_ACCENT = '#0a84ff'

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
  // Native first: in System mode `prefers-color-scheme` only reflects macOS once themeSource is 'system'.
  void native('app.setTheme', { mode }).finally(() => apply(mode))
  apply(mode)
}

/** `system` or a `#rrggbb` override. */
export function accentChoice(): string {
  const v = localStorage.getItem(ACCENT_KEY)
  return v && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : 'system'
}

/** Black or white text on `hex`, whichever reads better (WCAG relative luminance). */
export function readableOn(hex: string): '#000000' | '#ffffff' {
  const n = Number.parseInt(hex.slice(1), 16)
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  // Contrast with white = 1.05 / (l + 0.05); with black = (l + 0.05) / 0.05. Pick the larger.
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000'
}

function applyAccent(): void {
  const choice = accentChoice()
  const hex = choice === 'system' ? (systemAccent ?? DEFAULT_ACCENT) : choice
  const style = document.documentElement.style
  style.setProperty('--ck-accent-base', hex)
  style.setProperty('--ck-accent-fg', readableOn(hex))
}

export function setAccentChoice(choice: string): void {
  if (choice === 'system') localStorage.removeItem(ACCENT_KEY)
  else localStorage.setItem(ACCENT_KEY, choice)
  applyAccent()
}

export const currentSystemAccent = (): string | null => systemAccent

/** Re-read the macOS accent (main pushes `accent-changed` when System Settings change it). */
export async function refreshSystemAccent(): Promise<void> {
  try {
    systemAccent = (await native('app.info', {})).accent
  } catch {
    systemAccent = null
  }
  applyAccent()
}

/** Apply the saved theme + accent and follow OS changes while in System mode. */
export function initTheme(): void {
  media = window.matchMedia('(prefers-color-scheme: light)')
  media.addEventListener('change', () => themeMode() === 'system' && apply('system'))
  applyAccent()
  setThemeMode(themeMode())
  void refreshSystemAccent()
}
