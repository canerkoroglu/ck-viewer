import type { MessageKey } from '@shared/i18n'

/** Appearance values (pure): theme mode and accent colour parsing, readable text colour on an accent. */

export type ThemeMode = 'dark' | 'light' | 'system'

/** Override swatches (macOS accent palette); `system` follows System Settings › Appearance › Accent colour. */
export const ACCENT_PRESETS: { id: string; name: MessageKey }[] = [
  { id: '#0a84ff', name: 'settings.general.accentNames.blue' },
  { id: '#bf5af2', name: 'settings.general.accentNames.purple' },
  { id: '#ff375f', name: 'settings.general.accentNames.pink' },
  { id: '#ff453a', name: 'settings.general.accentNames.red' },
  { id: '#ff9f0a', name: 'settings.general.accentNames.orange' },
  { id: '#ffd60a', name: 'settings.general.accentNames.yellow' },
  { id: '#30d158', name: 'settings.general.accentNames.green' },
  { id: '#8e8e93', name: 'settings.general.accentNames.graphite' }
]
export const DEFAULT_ACCENT = '#0a84ff'

/** Stored theme → mode; anything unknown (or nothing stored) is the dark default. */
export function parseThemeMode(v: string | null): ThemeMode {
  return v === 'light' || v === 'system' ? v : 'dark'
}

/** Stored accent → `system` or a lower-case `#rrggbb` override. */
export function parseAccent(v: string | null): string {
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
