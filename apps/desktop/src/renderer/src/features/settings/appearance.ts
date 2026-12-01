import type { MessageKey } from '@shared/i18n'

/** Appearance values (pure): theme mode and accent colour parsing, soft per-theme accent tones. */

export type ThemeMode = 'dark' | 'light' | 'system'

/** Override swatches (hues of the macOS accent palette, shown as soft tones); `system` follows System Settings › Appearance › Accent colour. */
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

// --- Accent tones ---------------------------------------------------------------------------------
// The accent (macOS's or a swatch) is never used raw: saturated system colours glare on the dark UI and wash out text
// on the light one. Each theme gets soft tones of the same hue, fixed in OKLCH lightness with capped chroma:
// - dark: pastel accent text/rings and a pastel fill with dark text on it;
// - light: a muted mid-tone for accent text (≥ 4.5:1 on every panel) and a pale fill with deep text on it.

export interface AccentTone {
  /** Accent text, links, rings, focus outlines, tints. */
  text: string
  /** Filled surfaces: primary buttons, switches, badges. */
  fill: string
  /** Text and icons on `fill`. */
  on: string
}
export interface AccentTones {
  dark: AccentTone
  light: AccentTone
}

type Lch = [number, number, number]

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

function hexToOklch(hex: string): Lch {
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [L, Math.hypot(A, B), Math.atan2(B, A)]
}

/** Linear sRGB of an OKLCH colour (may fall outside 0..1). */
function oklchToLinear([L, C, h]: Lch): [number, number, number] {
  const A = C * Math.cos(h)
  const B = C * Math.sin(h)
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ]
}

/** OKLCH → `#rrggbb`, lowering chroma until the colour fits sRGB (hue and lightness kept). */
function oklchToHex([L, C, h]: Lch): string {
  let c = C
  let rgb = oklchToLinear([L, c, h])
  for (let i = 0; i < 24 && rgb.some((v) => v < -1e-6 || v > 1 + 1e-6); i++) rgb = oklchToLinear([L, (c *= 0.85), h])
  return `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, fromLinear(Math.min(1, Math.max(0, v))))) * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`
}

const tone = (src: Lch, L: number, maxC: number): string => oklchToHex([L, Math.min(src[1], maxC), src[2]])

/** Soft dark- and light-theme tones of an accent colour. */
export function accentTones(hex: string): AccentTones {
  const src = hexToOklch(/^#[0-9a-f]{6}$/i.test(hex) ? hex : DEFAULT_ACCENT)
  return {
    dark: { text: tone(src, 0.8, 0.1), fill: tone(src, 0.78, 0.085), on: tone(src, 0.24, 0.04) },
    light: { text: tone(src, 0.48, 0.12), fill: tone(src, 0.9, 0.05), on: tone(src, 0.32, 0.08) }
  }
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16)
    const [r, g, bl] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
