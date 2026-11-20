import { describe, expect, it } from 'vitest'
import { computeEvents, detectHome, formatDayRange, formatMonthRange, joinNames, dayOf, type EvPhoto, type EventParams } from '../src/core/events/segment'
import { setLocale } from '@shared/i18n'

const H = 3600_000
const D = 24 * H
/** taken_local for a wall-clock time (UTC fields carry local time). */
const at = (y: number, m: number, d: number, h = 12, min = 0) => Date.UTC(y, m - 1, d, h, min)

let seq = 1
function shots(start: number, n: number, stepMin: number, place: Partial<EvPhoto> | null): EvPhoto[] {
  return Array.from({ length: n }, (_, i) => ({
    id: seq++,
    t: start + i * stepMin * 60_000,
    lat: place?.lat ?? null,
    lon: place?.lon ?? null,
    cc: place?.cc ?? null,
    admin1: place?.admin1 ?? null,
    city: place?.city ?? null,
    rating: 0,
    fav: false
  }))
}

const ROME = { lat: 41.9028, lon: 12.4964, cc: 'IT', admin1: 'Lazio', city: 'Rome' }
const FLORENCE = { lat: 43.7696, lon: 11.2558, cc: 'IT', admin1: 'Tuscany', city: 'Florence' }
const TOKYO = { lat: 35.6762, lon: 139.6503, cc: 'JP', admin1: 'Tokyo', city: 'Tokyo' }
const KYOTO = { lat: 34.9858, lon: 135.7588, cc: 'JP', admin1: 'Kyoto', city: 'Kyoto' }
const BERLIN = { lat: 52.52, lon: 13.405, cc: 'DE', admin1: 'State of Berlin', city: 'Berlin' }
const POTSDAM = { lat: 52.39, lon: 13.06, cc: 'DE', admin1: 'Brandenburg', city: 'Potsdam' }
const PARIS = { lat: 48.8566, lon: 2.3522, cc: 'FR', admin1: 'Île-de-France', city: 'Paris' }
const NAMES: Record<string, string> = { IT: 'Italy', JP: 'Japan', DE: 'Germany', FR: 'France', ES: 'Spain', PT: 'Portugal', NL: 'Netherlands' }

const params = (over: Partial<EventParams> = {}): EventParams => ({
  gapHours: 8,
  tripKm: 100,
  home: { lat: BERLIN.lat, lon: BERLIN.lon },
  homeCc: 'DE',
  countryName: (cc) => NAMES[cc] ?? cc,
  continentOf: () => 'EU',
  ...over
})

describe('date formatting', () => {
  it('formats day and month ranges', () => {
    const d = (y: number, m: number, dd: number) => dayOf(at(y, m, dd))
    expect(formatDayRange(d(2023, 12, 24), d(2023, 12, 24))).toBe('24 Dec 2023')
    expect(formatDayRange(d(2025, 5, 10), d(2025, 5, 16))).toBe('10–16 May 2025')
    expect(formatDayRange(d(2025, 4, 28), d(2025, 5, 3))).toBe('28 Apr – 3 May 2025')
    expect(formatDayRange(d(2023, 12, 30), d(2024, 1, 2))).toBe('30 Dec 2023 – 2 Jan 2024')
    expect(formatMonthRange(d(2025, 5, 10), d(2025, 5, 16))).toBe('May 2025')
    expect(formatMonthRange(d(2025, 4, 28), d(2025, 5, 3))).toBe('Apr–May 2025')
    expect(formatMonthRange(d(2023, 12, 30), d(2024, 1, 2))).toBe('Dec 2023 – Jan 2024')
    expect(joinNames(['Rome'])).toBe('Rome')
    expect(joinNames(['Rome', 'Florence'])).toBe('Rome & Florence')
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B & C')
  })
  it('counts late nights to the previous day', () => {
    expect(dayOf(at(2023, 12, 25, 2, 38))).toBe(dayOf(at(2023, 12, 24, 20)))
    expect(dayOf(at(2023, 12, 25, 5))).toBe(dayOf(at(2023, 12, 24)) + 1)
  })
})

describe('segmentation', () => {
  it('splits on time gaps and drops tiny clusters', () => {
    const ps = [...shots(at(2024, 3, 2, 10), 5, 20, BERLIN), ...shots(at(2024, 3, 2, 22), 2, 5, BERLIN), ...shots(at(2024, 3, 9, 15), 4, 30, BERLIN)]
    const ev = computeEvents(ps, params())
    expect(ev.map((e) => [e.kind, e.photoIds.length, e.title])).toEqual([
      ['event', 5, 'Berlin, 2 Mar 2024'],
      ['event', 4, 'Berlin, 9 Mar 2024']
    ])
    // A smaller gap setting splits the first afternoon.
    expect(computeEvents(shots(at(2024, 3, 2, 10), 6, 90, BERLIN), params({ gapHours: 1 }))).toHaveLength(0)
  })

  it('splits on large GPS jumps within the gap', () => {
    const ps = [...shots(at(2024, 6, 1, 9), 4, 30, BERLIN), ...shots(at(2024, 6, 1, 13), 4, 30, PARIS)]
    const ev = computeEvents(ps, params())
    expect(ev).toHaveLength(2)
    expect(ev[0].title).toBe('Berlin, 1 Jun 2024')
    expect(ev[1]).toMatchObject({ kind: 'event', title: 'Paris, 1 Jun 2024', countryCc: 'FR' })
    expect(ev[1].distanceKm).toBeGreaterThan(800)
  })

  it('merges away days into a trip titled by country (the fixture library)', () => {
    const ps = [
      ...shots(at(2023, 12, 24, 20, 28), 3, 185, BERLIN), // ends 02:38 next day
      ...shots(at(2024, 10, 2, 10, 14), 3, 185, TOKYO),
      ...shots(at(2024, 10, 5, 16, 51), 3, 185, KYOTO),
      ...shots(at(2025, 5, 10, 10), 4, 185, ROME),
      ...shots(at(2025, 5, 13, 11, 37), 3, 185, FLORENCE)
    ]
    const ev = computeEvents(ps, params())
    expect(ev.map((e) => [e.kind, e.title, e.placeName])).toEqual([
      ['event', 'Berlin, 24 Dec 2023', 'Berlin'],
      ['trip', 'Trip to Japan, Oct 2024', 'Tokyo & Kyoto'],
      ['trip', 'Trip to Italy, May 2025', 'Rome & Florence']
    ])
    const italy = ev[2]
    expect(italy.photoIds).toHaveLength(7)
    expect(italy.dayCount).toBe(2)
    expect(italy.distanceKm).toBeGreaterThan(1000)
  })

  it('absorbs GPS-less photos inside a trip but not around it', () => {
    const ps = [
      ...shots(at(2025, 5, 9, 9), 3, 30, null), // at home, no GPS (before the trip, gap > 8 h)
      ...shots(at(2025, 5, 10, 10), 4, 60, ROME),
      ...shots(at(2025, 5, 11, 12), 3, 60, null), // phone without GPS on day 2
      ...shots(at(2025, 5, 12, 10), 4, 60, FLORENCE)
    ]
    const ev = computeEvents(ps, params())
    expect(ev.map((e) => [e.kind, e.photoIds.length])).toEqual([
      ['event', 3],
      ['trip', 11]
    ])
    expect(ev[0].title).toBe('9 May 2025')
  })

  it('titles domestic, weekend, multi-country and continental trips', () => {
    // Domestic multi-city trip: cities instead of "Trip to Italy".
    const dom = computeEvents(
      [...shots(at(2025, 5, 10, 10), 4, 60, ROME), ...shots(at(2025, 5, 13, 10), 4, 60, FLORENCE)],
      params({ home: { lat: 45.46, lon: 9.19 }, homeCc: 'IT' })
    )
    expect(dom.map((e) => e.title)).toEqual(['Rome & Florence, 10–13 May 2025'])
    // Days apart beyond the trip gap stay separate.
    expect(computeEvents([...shots(at(2025, 5, 10, 10), 4, 60, ROME), ...shots(at(2025, 5, 16, 10), 4, 60, FLORENCE)], params()).map((e) => e.title)).toEqual([
      'Rome, 10 May 2025',
      'Florence, 16 May 2025'
    ])
    // Fri–Sun in one city.
    const wk = computeEvents(
      [...shots(at(2024, 10, 4, 18), 3, 60, KYOTO), ...shots(at(2024, 10, 5, 10), 3, 60, KYOTO), ...shots(at(2024, 10, 6, 10), 3, 60, KYOTO)],
      params()
    )
    expect(wk.map((e) => [e.kind, e.title])).toEqual([['trip', 'Weekend in Kyoto']])
    // Mid-week single-city trip.
    const city = computeEvents([...shots(at(2024, 10, 7, 10), 3, 60, KYOTO), ...shots(at(2024, 10, 9, 10), 3, 60, KYOTO)], params())
    expect(city[0].title).toBe('Trip to Kyoto, Oct 2024')
    // Two countries.
    const two = computeEvents([...shots(at(2025, 5, 30, 10), 4, 60, PARIS), ...shots(at(2025, 6, 2, 10), 4, 60, ROME)], params())
    expect(two[0].title).toBe('Trip to France & Italy, May–Jun 2025')
    // Four European countries → continent.
    const spots = [
      PARIS,
      ROME,
      { lat: 40.4168, lon: -3.7038, cc: 'ES', admin1: 'Madrid', city: 'Madrid' },
      { lat: 38.7223, lon: -9.1393, cc: 'PT', admin1: 'Lisbon', city: 'Lisbon' }
    ]
    const eu = computeEvents(
      spots.flatMap((s, i) => shots(at(2025, 7, 1 + i * 2, 10), 4, 60, s)),
      params()
    )
    expect(eu.map((e) => e.title)).toEqual(['Trip to Europe, Jul 2025'])
  })

  it('keeps a short day trip near home as an event', () => {
    const ev = computeEvents(shots(at(2024, 8, 3, 10), 5, 40, POTSDAM), params())
    expect(ev.map((e) => [e.kind, e.title])).toEqual([['event', 'Potsdam, 3 Aug 2024']])
  })

  it('without a home there are no trips', () => {
    const ev = computeEvents([...shots(at(2025, 5, 10, 10), 4, 60, ROME), ...shots(at(2025, 5, 12, 10), 4, 60, FLORENCE)], params({ home: null, homeCc: null }))
    expect(ev.map((e) => e.kind)).toEqual(['event', 'event'])
  })

  it('picks a favourite/top-rated cover', () => {
    const ps = shots(at(2024, 3, 2, 10), 5, 20, BERLIN)
    ps[3].rating = 4
    ps[1].fav = true
    expect(computeEvents(ps, params())[0].coverId).toBe(ps[1].id)
  })
})

describe('localized titles', () => {
  it('builds titles from the active catalog with its month names', () => {
    const TR: Record<string, string> = { IT: 'İtalya', JP: 'Japonya', DE: 'Almanya' }
    setLocale('tr')
    try {
      const d = (y: number, m: number, dd: number) => dayOf(at(y, m, dd))
      expect(formatDayRange(d(2023, 12, 24), d(2023, 12, 24))).toBe('24 Aralık 2023')
      expect(formatMonthRange(d(2025, 4, 28), d(2025, 5, 3))).toBe('Nisan–Mayıs 2025')
      expect(joinNames(['A', 'B', 'C'])).toBe('A, B ve C')
      const ps = [
        ...shots(at(2023, 12, 24, 20, 28), 3, 185, BERLIN),
        ...shots(at(2025, 5, 10, 10), 4, 185, ROME),
        ...shots(at(2025, 5, 13, 11, 37), 3, 185, FLORENCE)
      ]
      const ev = computeEvents(ps, params({ countryName: (cc) => TR[cc] ?? cc }))
      expect(ev.map((e) => [e.title, e.placeName])).toEqual([
        ['Berlin, 24 Aralık 2023', 'Berlin'],
        ['İtalya seyahati, Mayıs 2025', 'Rome ve Florence']
      ])
    } finally {
      setLocale('en')
    }
  })
})

describe('home detection', () => {
  it('prefers the cell seen on most distinct days over trip bursts', () => {
    const pts = [
      ...Array.from({ length: 40 }, (_, i) => ({ t: at(2024, 1, 1) + i * 9 * D, lat: BERLIN.lat + (i % 3) * 0.01, lon: BERLIN.lon })),
      ...Array.from({ length: 400 }, (_, i) => ({ t: at(2024, 5, 10) + i * 10 * 60_000, lat: ROME.lat, lon: ROME.lon }))
    ]
    const h = detectHome(pts)!
    expect(h.confident).toBe(true)
    expect(h.lat).toBeCloseTo(BERLIN.lat, 1)
    expect(h.lon).toBeCloseTo(BERLIN.lon, 1)
  })
  it('is not confident for trip-only libraries', () => {
    const pts = [
      { t: at(2025, 5, 10), lat: ROME.lat, lon: ROME.lon },
      { t: at(2024, 10, 2), lat: TOKYO.lat, lon: TOKYO.lon },
      { t: at(2023, 12, 24), lat: BERLIN.lat, lon: BERLIN.lon }
    ]
    expect(detectHome(pts)?.confident).toBe(false)
    expect(detectHome([])).toBeNull()
  })
})
