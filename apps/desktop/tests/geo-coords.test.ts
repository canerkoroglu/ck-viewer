import { describe, expect, it } from 'vitest'
import { formatCoords, parseCoords } from '../src/renderer/src/features/map/coords'

describe('coordinate entry', () => {
  it('parses decimal pairs and map URLs', () => {
    expect(parseCoords('41.9028, 12.4964')).toEqual({ lat: 41.9028, lon: 12.4964 })
    expect(parseCoords('-33.8688 151.2093')).toEqual({ lat: -33.8688, lon: 151.2093 })
    expect(parseCoords('https://www.google.com/maps/@43.7696,11.2558,15z')).toEqual({ lat: 43.7696, lon: 11.2558 })
    expect(parseCoords('https://www.openstreetmap.org/?ll=35.6762,139.6503')).toEqual({ lat: 35.6762, lon: 139.6503 })
  })
  it('parses DMS and degree-minute notations with hemispheres', () => {
    const p = parseCoords(`41°54'10.1"N 12°29'47.0"E`)!
    expect(p.lat).toBeCloseTo(41.90281, 4)
    expect(p.lon).toBeCloseTo(12.49639, 4)
    const q = parseCoords(`33°52'7.7"S, 151°12'33.5"E`)!
    expect(q.lat).toBeCloseTo(-33.8688, 3)
    expect(q.lon).toBeCloseTo(151.2093, 3)
    const r = parseCoords(`N 52° 31.2' E 13° 24.3'`)!
    expect(r.lat).toBeCloseTo(52.52, 3)
    expect(r.lon).toBeCloseTo(13.405, 3)
    const w = parseCoords(`40.7128 N, 74.0060 W`)!
    expect(w).toEqual({ lat: 40.7128, lon: -74.006 })
  })
  it('rejects garbage and out-of-range values', () => {
    expect(parseCoords('')).toBeNull()
    expect(parseCoords('Rome')).toBeNull()
    expect(parseCoords('91, 10')).toBeNull()
    expect(parseCoords('10, 181')).toBeNull()
    expect(parseCoords(`41°75'N 12°E`)).toBeNull()
  })
  it('formats coordinates', () => {
    expect(formatCoords(41.9028, -12.4964)).toBe('41.90280° N, 12.49640° W')
  })
})
