import { describe, expect, it } from 'vitest'
import { ACCENT_PRESETS, accentTones } from '../src/renderer/src/features/settings/appearance'

/** Soft accent tones: readable in both themes for every swatch and for any macOS accent. */

// Theme surfaces (styles.css): dark bg/panel/panel-2/elev, light bg/panel/panel-2/elev.
const DARK = ['#1c1c1e', '#232325', '#2a2a2d', '#313135']
const LIGHT = ['#f5f5f7', '#ebebee', '#e2e2e6', '#ffffff']
const SAMPLES = [...ACCENT_PRESETS.map((p) => p.id), '#007aff', '#e5484d', '#00ff00', '#000000', '#ffffff', '#123456']

/** WCAG contrast ratio of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16)
    const [r, g, bl] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

describe('accent tones', () => {
  it.each(SAMPLES)('%s: accent text and text on fills meet WCAG AA in both themes', (hex) => {
    const t = accentTones(hex)
    for (const bg of DARK) expect(contrast(t.dark.text, bg), `dark text on ${bg}`).toBeGreaterThanOrEqual(4.5)
    for (const bg of LIGHT) expect(contrast(t.light.text, bg), `light text on ${bg}`).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t.dark.on, t.dark.fill)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t.light.on, t.light.fill)).toBeGreaterThanOrEqual(4.5)
  })

  it('softens the saturated system blue and keeps its hue', () => {
    const t = accentTones('#0a84ff')
    expect(t.dark.fill).not.toBe('#0a84ff')
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(t.dark.fill.slice(i, i + 2), 16))
    expect(b).toBeGreaterThan(r)
    expect(b).toBeGreaterThan(g)
    // Pastel: light and low-chroma (channels close together).
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(110)
  })
})
