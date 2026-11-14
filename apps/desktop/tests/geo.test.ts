import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Geocoder, haversineKm, radiusBoxes } from '../src/core/geo/geonames'
import { normBBox } from '../src/core/geo/clusters'

const DB = join(__dirname, '..', 'resources', 'geo', 'geonames.sqlite')

describe('haversine & boxes', () => {
  it('measures great-circle distances', () => {
    expect(haversineKm(41.9028, 12.4964, 43.7696, 11.2558)).toBeCloseTo(231, -1) // Rome → Florence
    expect(haversineKm(52.52, 13.405, 52.52, 13.405)).toBe(0)
    expect(haversineKm(0, 179.9, 0, -179.9)).toBeCloseTo(22.2, 0) // across the antimeridian
  })
  it('splits radius boxes at the antimeridian and clamps at the poles', () => {
    expect(radiusBoxes(0, 179.95, 50)).toHaveLength(2)
    expect(radiusBoxes(0, 0, 50)).toHaveLength(1)
    const polar = radiusBoxes(89.99, 10, 50)
    expect(polar).toEqual([[expect.any(Number), 90, -180, 180]])
  })
  it('normalises map viewports', () => {
    expect(normBBox({ west: -200, south: -10, east: 300, north: 10 })).toEqual([-180, -10, 180, 10])
    expect(normBBox({ west: 170, south: -10, east: 190, north: 10 })).toEqual([170, -10, -170, 10])
  })
})

describe.skipIf(!existsSync(DB))('offline reverse geocoding (geonames.sqlite)', () => {
  const geo = existsSync(DB) ? new Geocoder(DB) : null
  afterAll(() => geo?.close())
  const rev = (lat: number, lon: number) => geo!.reverse(lat, lon)

  it('maps the fixture trip coordinates to their cities', () => {
    // Fixture jitter: +0…0.008° lat, +0…0.012° lon.
    for (const [lat, lon] of [
      [41.9028, 12.4964],
      [41.9108, 12.5084]
    ])
      expect(rev(lat, lon)).toMatchObject({ name: 'Rome', cc: 'IT', admin1: 'Lazio' })
    expect(rev(43.7696, 11.2558)).toMatchObject({ name: 'Florence', cc: 'IT', admin1: 'Tuscany' })
    for (const [lat, lon] of [
      [35.6762, 139.6503],
      [35.6842, 139.6623]
    ])
      expect(rev(lat, lon)).toMatchObject({ name: 'Tokyo', cc: 'JP' })
    expect(rev(34.9858, 135.7588)).toMatchObject({ name: 'Kyoto', cc: 'JP' })
    expect(rev(52.52, 13.405)).toMatchObject({ name: 'Berlin', cc: 'DE' })
  })

  it('keeps small towns next to big cities and falls back with distance', () => {
    expect(rev(41.8, 12.6)?.name).toBe('Ciampino')
    expect(rev(37.4419, -122.143)?.name).toBe('Palo Alto')
    const remote = rev(-21.5, 165.5) // New Caledonia interior: nearest town tens of km away
    expect(remote?.cc).toBe('NC')
    expect(rev(0, -140)).toBeNull() // mid-Pacific
    expect(rev(NaN, 0)).toBeNull()
  })

  it('is fast enough for bulk geocoding', () => {
    const t0 = performance.now()
    let n = 0
    for (let i = 0; i < 2000; i++) if (rev(35 + (i % 40) * 0.5, -10 + (i % 70) * 0.7)) n++
    const perSec = 2000 / ((performance.now() - t0) / 1000)
    expect(n).toBeGreaterThan(0)
    // Floor tolerant of a loaded machine (the full suite runs files in parallel); typical is > 5000/s.
    expect(perSec).toBeGreaterThan(500)
  })

  it('searches places offline, exact names and big cities first', () => {
    expect(geo!.search('Rome')[0]).toMatchObject({ name: 'Rome', cc: 'IT' })
    expect(geo!.search('toky')[0]?.name).toBe('Tokyo') // prefix match, most populous first
    expect(geo!.search('Florence Italy')[0]).toMatchObject({ name: 'Florence', cc: 'IT' })
    expect(geo!.search('München')[0]).toMatchObject({ name: 'Munich', cc: 'DE' })
    expect(geo!.search('"*')).toEqual([])
  })

  it('resolves time-zone home fallbacks and countries', () => {
    expect(geo!.timezonePlace('Europe/Berlin')?.name).toBe('Berlin')
    expect(geo!.timezonePlace('Europe/Istanbul')?.name).toBe('Istanbul')
    expect(geo!.country('it')).toMatchObject({ name: 'Italy', continent: 'EU' })
  })
})
