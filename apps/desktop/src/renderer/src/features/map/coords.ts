/** Coordinate entry for "Set location…": decimal, DMS and degree-minute notations, map URLs. Pure (unit-tested). */

export interface LatLon {
  lat: number
  lon: number
}

const NUM = String.raw`[-+]?\d+(?:[.,]\d+)?`
/** One component: optional hemisphere before/after, degrees with optional minutes/seconds. */
const PART = new RegExp(
  String.raw`([NSEW])?\s*(${NUM})\s*(?:°|º|d|\s)?\s*(?:(${NUM})\s*(?:'|′|m|\s)\s*)?(?:(${NUM})\s*(?:"|″|''|s)?\s*)?([NSEW])?`,
  'iy'
)

const num = (s: string | undefined): number => (s === undefined ? 0 : Number(s.replace(',', '.')))

function parsePart(src: string): { value: number; hemi: string | null; rest: string } | null {
  const s = src.trimStart()
  PART.lastIndex = 0
  const m = PART.exec(s)
  if (!m || m[2] === undefined) return null
  const deg = num(m[2])
  const min = num(m[3])
  const sec = num(m[4])
  if (min < 0 || min >= 60 || sec < 0 || sec >= 60) return null
  let value = Math.abs(deg) + min / 60 + sec / 3600
  if (deg < 0 || Object.is(deg, -0)) value = -value
  const hemi = (m[1] ?? m[5] ?? '').toUpperCase() || null
  if (hemi === 'S' || hemi === 'W') value = -Math.abs(value)
  return { value, hemi, rest: s.slice(m[0].length) }
}

export function parseCoords(text: string): LatLon | null {
  const t = text.trim()
  if (!t) return null
  const url = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(t) ?? /[?&](?:q|ll|query)=(-?\d+(?:\.\d+)?)(?:,|%2C)(-?\d+(?:\.\d+)?)/i.exec(t)
  const pair = url ? `${url[1]}, ${url[2]}` : t
  // Decimal "lat, lon" / "lat lon" fast path (commas as separators, not decimal marks).
  const dec = /^\s*([-+]?\d+(?:\.\d+)?)\s*[,;\s]\s*([-+]?\d+(?:\.\d+)?)\s*$/.exec(pair)
  let lat: number
  let lon: number
  if (dec) {
    lat = Number(dec[1])
    lon = Number(dec[2])
  } else {
    const a = parsePart(pair)
    if (!a) return null
    const b = parsePart(a.rest.replace(/^\s*[,;/]?\s*/, ''))
    if (!b || b.rest.trim()) return null
    // Hemisphere letters may come in either order ("E 12° … N 41° …").
    const swap = a.hemi === 'E' || a.hemi === 'W' || b.hemi === 'N' || b.hemi === 'S'
    lat = swap ? b.value : a.value
    lon = swap ? a.value : b.value
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon }
}

export function formatCoords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(5)}° ${lon >= 0 ? 'E' : 'W'}`
}
