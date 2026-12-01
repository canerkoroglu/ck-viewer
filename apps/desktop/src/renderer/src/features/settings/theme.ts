import { native } from '../../lib/rpc'
import { logged, reportError } from '../../lib/report'
import { DEFAULT_ACCENT, accentTones, parseAccent, parseThemeMode, type ThemeMode } from './appearance'

/**
 * Theme (UI_UX §6): dark (default), light, or follow macOS live; accent colour from System Settings or an override.
 * Device preferences, so they live in localStorage. The native appearance (window chrome, `prefers-color-scheme`)
 * follows through main's `app.setTheme`.
 */

const KEY = 'ck.theme'
const ACCENT_KEY = 'ck.accent'
let media: MediaQueryList | null = null
let systemAccent: string | null = null

export const themeMode = (): ThemeMode => parseThemeMode(localStorage.getItem(KEY))

function apply(mode: ThemeMode): void {
  const light = mode === 'light' || (mode === 'system' && !!media?.matches)
  const html = document.documentElement
  html.classList.toggle('light', light)
  html.classList.toggle('dark', !light)
}

export function setThemeMode(mode: ThemeMode): void {
  localStorage.setItem(KEY, mode)
  // Native first: in System mode `prefers-color-scheme` only reflects macOS once themeSource is 'system'.
  void native('app.setTheme', { mode })
    .finally(() => apply(mode))
    .catch(logged('app.setTheme'))
  apply(mode)
}

/** `system` or a `#rrggbb` override. */
export const accentChoice = (): string => parseAccent(localStorage.getItem(ACCENT_KEY))

function applyAccent(): void {
  const choice = accentChoice()
  const hex = choice === 'system' ? (systemAccent ?? DEFAULT_ACCENT) : choice
  // Soft tones per theme (styles.css picks the set of the current theme); the raw colour is never painted.
  const tones = accentTones(hex)
  const style = document.documentElement.style
  for (const mode of ['dark', 'light'] as const) {
    style.setProperty(`--ck-accent-${mode}`, tones[mode].text)
    style.setProperty(`--ck-accent-fill-${mode}`, tones[mode].fill)
    style.setProperty(`--ck-accent-on-${mode}`, tones[mode].on)
  }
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
  } catch (e) {
    // The default accent stands in; the next `accent-changed` retries.
    reportError('app.info accent', e)
    systemAccent = null
  }
  applyAccent()
}

/** Apply the saved theme + accent and follow OS changes while in System mode. */
export function initTheme(): void {
  media = window.matchMedia('(prefers-color-scheme: light)')
  media.addEventListener('change', () => {
    if (themeMode() === 'system') apply('system')
  })
  applyAccent()
  setThemeMode(themeMode())
  void refreshSystemAccent()
}
