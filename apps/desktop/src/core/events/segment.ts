import { haversineKm } from '../geo/geonames'

/**
 * Automatic events & trips (after-task #5). Pure functions over photos sorted by local capture time,
 * so the algorithm is unit-testable without a catalog.
 *
 * 1. Segment: split on gaps > gapHours and on GPS jumps > tripKm.
 * 2. Classify segments away/home by distance of their median location from home (≥ tripKm).
 * 3. Merge runs of away segments (plus GPS-less segments between them) separated by ≤ TRIP_GAP into trips
 *    when they span ≥ 2 days or several places.
 * 4. Drop non-trip segments with fewer than MIN_PHOTOS photos.
 * 5. Titles from geocoded places + dates ("Trip to Italy, May 2025", "Berlin, 24 Dec 2023", "Weekend in Kyoto").
 *
 * Times are `taken_local` values: wall-clock milliseconds expressed in UTC fields.
 */

export interface EvPhoto {
  id: number
  /** taken_local (ms, wall clock as UTC). */
  t: number
  lat: number | null
  lon: number | null
  cc: string | null
  admin1: string | null
  city: string | null
  rating: number
  fav: boolean
}

export interface LatLon {
  lat: number
  lon: number
}

export interface EventParams {
  gapHours: number
  tripKm: number
  home: LatLon | null
  /** ISO country of home (domestic trips are titled by cities rather than "Trip to <country>"). */
  homeCc?: string | null
  countryName(cc: string): string
  continentOf?(cc: string): string | null
}

export interface ComputedEvent {
  kind: 'event' | 'trip'
  photoIds: number[]
  start: number
  end: number
  dayCount: number
  title: string
  placeName: string | null
  countryCc: string | null
  centerLat: number | null
  centerLon: number | null
  distanceKm: number | null
  coverId: number
}

const HOUR = 3600_000
const DAY = 24 * HOUR
/** Days start at 04:00 so a late night belongs to the evening before. */
const DAY_SHIFT = 4 * HOUR
/** Max gap between away segments of the same trip. */
export const TRIP_GAP_MS = 4 * DAY
export const MIN_PHOTOS = 3

export const dayOf = (t: number): number => Math.floor((t - DAY_SHIFT) / DAY)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const CONTINENTS: Record<string, string> = { EU: 'Europe', AS: 'Asia', AF: 'Africa', NA: 'North America', SA: 'South America', OC: 'Oceania', AN: 'Antarctica' }

const ymd = (day: number) => {
  const d = new Date(day * DAY)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay() }
}

/** "24 Dec 2023", "10–16 May 2025", "28 Apr – 3 May 2025", "30 Dec 2023 – 2 Jan 2024". */
export function formatDayRange(startDay: number, endDay: number): string {
  const a = ymd(startDay)
  const b = ymd(endDay)
  if (startDay === endDay) return `${a.d} ${MONTHS[a.m]} ${a.y}`
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${MONTHS[a.m]} ${a.y}`
  if (a.y === b.y) return `${a.d} ${MONTHS[a.m]} – ${b.d} ${MONTHS[b.m]} ${a.y}`
  return `${a.d} ${MONTHS[a.m]} ${a.y} – ${b.d} ${MONTHS[b.m]} ${b.y}`
}

/** "May 2025", "Apr–May 2025", "Dec 2023 – Jan 2024". */
export function formatMonthRange(startDay: number, endDay: number): string {
  const a = ymd(startDay)
  const b = ymd(endDay)
  if (a.y === b.y && a.m === b.m) return `${MONTHS[a.m]} ${a.y}`
  if (a.y === b.y) return `${MONTHS[a.m]}–${MONTHS[b.m]} ${a.y}`
  return `${MONTHS[a.m]} ${a.y} – ${MONTHS[b.m]} ${b.y}`
}

/** "A", "A & B", "A, B & C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function centerOf(ps: EvPhoto[]): LatLon | null {
  const g = ps.filter((p) => p.lat !== null && p.lon !== null)
  if (!g.length) return null
  return { lat: median(g.map((p) => p.lat!)), lon: median(g.map((p) => p.lon!)) }
}

/**
 * Home = the ~10 km geocell seen on the most distinct days (photo bursts on trips count once per day).
 * Returns `confident` when that cell clearly dominates (≥ 3 days and ≥ 1.5× the runner-up).
 */
export function detectHome(points: { t: number; lat: number; lon: number }[]): (LatLon & { days: number; confident: boolean }) | null {
  const cells = new Map<string, { days: Set<number>; lat: number[]; lon: number[] }>()
  for (const p of points) {
    const key = `${Math.round(p.lat * 10)}:${Math.round(p.lon * 10)}`
    let c = cells.get(key)
    if (!c) cells.set(key, (c = { days: new Set(), lat: [], lon: [] }))
    c.days.add(dayOf(p.t))
    if (c.lat.length < 2000) {
      c.lat.push(p.lat)
      c.lon.push(p.lon)
    }
  }
  const ranked = [...cells.values()].sort((a, b) => b.days.size - a.days.size || b.lat.length - a.lat.length)
  if (!ranked.length) return null
  const [best, second] = ranked
  const days = best.days.size
  const confident = days >= 3 && (!second || days >= 1.5 * second.days.size)
  return { lat: median(best.lat), lon: median(best.lon), days, confident }
}

interface Seg {
  photos: EvPhoto[]
  center: LatLon | null
  away: boolean
}

function split(photos: EvPhoto[], p: EventParams): EvPhoto[][] {
  const gap = p.gapHours * HOUR
  const out: EvPhoto[][] = []
  let cur: EvPhoto[] = []
  let last: EvPhoto | null = null
  let lastGps: EvPhoto | null = null
  for (const ph of photos) {
    const hasGps = ph.lat !== null && ph.lon !== null
    const jump = hasGps && lastGps !== null && haversineKm(lastGps.lat!, lastGps.lon!, ph.lat!, ph.lon!) > p.tripKm
    if (last && (ph.t - last.t > gap || jump)) {
      out.push(cur)
      cur = []
      lastGps = null
    }
    cur.push(ph)
    last = ph
    if (hasGps) lastGps = ph
  }
  if (cur.length) out.push(cur)
  return out
}

interface PlaceCount {
  key: string
  name: string
  n: number
  /** Index of the first photo at this place (visit order). */
  first: number
}

function counts(ps: EvPhoto[], key: (p: EvPhoto) => string | null, name: (p: EvPhoto) => string): PlaceCount[] {
  const m = new Map<string, PlaceCount>()
  ps.forEach((p, i) => {
    const k = key(p)
    if (!k) return
    const c = m.get(k)
    if (c) c.n++
    else m.set(k, { key: k, name: name(p), n: 1, first: i })
  })
  return [...m.values()]
}

/** Places that matter for a title (≥ 10 % of geocoded photos, at least the most frequent one), in visit order. */
function significant(list: PlaceCount[]): PlaceCount[] {
  const total = list.reduce((s, c) => s + c.n, 0)
  const top = Math.max(0, ...list.map((c) => c.n))
  return list.filter((c) => c.n === top || c.n >= total * 0.1).sort((a, b) => a.first - b.first)
}

function isWeekend(days: number[]): boolean {
  if (days.length < 2 || days.length > 3) return false
  const wds = days.map((d) => ymd(d).wd)
  return wds.every((w) => w === 5 || w === 6 || w === 0) && wds.some((w) => w === 6 || w === 0)
}

export function titleFor(kind: 'event' | 'trip', ps: EvPhoto[], p: EventParams): { title: string; placeName: string | null; countryCc: string | null } {
  const days = [...new Set(ps.map((x) => dayOf(x.t)))].sort((a, b) => a - b)
  const first = days[0]
  const last = days[days.length - 1]
  const dates = formatDayRange(first, last)
  const months = formatMonthRange(first, last)
  const countries = significant(
    counts(
      ps,
      (x) => x.cc,
      (x) => p.countryName(x.cc!)
    )
  )
  const cities = significant(
    counts(
      ps,
      (x) => (x.city ? `${x.cc}|${x.admin1}|${x.city}` : null),
      (x) => x.city!
    )
  )
  const regions = significant(
    counts(
      ps,
      (x) => (x.admin1 ? `${x.cc}|${x.admin1}` : null),
      (x) => x.admin1!
    )
  )
  const countryCc = countries.reduce<PlaceCount | null>((best, c) => (!best || c.n > best.n ? c : best), null)?.key ?? null
  const cityNames = [...new Set(cities.map((c) => c.name))]
  const placeName = cityNames.length
    ? joinNames(cityNames.slice(0, 3)) + (cityNames.length > 3 ? ` & ${cityNames.length - 3} more` : '')
    : (countries[0]?.name ?? null)

  if (kind === 'trip') {
    if (!countries.length) return { title: `Trip, ${dates}`, placeName: null, countryCc: null }
    if (countries.length === 1) {
      const domestic = !!p.homeCc && countryCc === p.homeCc
      if (cityNames.length === 1) return { title: isWeekend(days) ? `Weekend in ${cityNames[0]}` : `Trip to ${cityNames[0]}, ${months}`, placeName, countryCc }
      if (!domestic) return { title: `Trip to ${countries[0].name}, ${months}`, placeName, countryCc }
      if (cityNames.length === 2) return { title: `${joinNames(cityNames)}, ${dates}`, placeName, countryCc }
      if (regions.length === 1) return { title: `Trip to ${regions[0].name}, ${months}`, placeName, countryCc }
      return { title: `${cityNames[0]}, ${cityNames[1]} & more, ${dates}`, placeName, countryCc }
    }
    if (countries.length <= 3) return { title: `Trip to ${joinNames(countries.map((c) => c.name))}, ${months}`, placeName, countryCc }
    const continents = new Set(countries.map((c) => p.continentOf?.(c.key) ?? null))
    const only = continents.size === 1 ? [...continents][0] : null
    if (only && CONTINENTS[only]) return { title: `Trip to ${CONTINENTS[only]}, ${months}`, placeName, countryCc }
    return { title: `Trip to ${countries[0].name}, ${countries[1].name} & ${countries.length - 2} more, ${months}`, placeName, countryCc }
  }
  if (!cityNames.length) return { title: countries.length ? `${countries[0].name}, ${dates}` : dates, placeName, countryCc }
  if (cityNames.length <= 2) return { title: `${joinNames(cityNames)}, ${dates}`, placeName, countryCc }
  if (regions.length === 1) return { title: `${regions[0].name}, ${dates}`, placeName, countryCc }
  return { title: `${cityNames[0]}, ${cityNames[1]} & more, ${dates}`, placeName, countryCc }
}

function build(kind: 'event' | 'trip', ps: EvPhoto[], p: EventParams): ComputedEvent {
  const center = centerOf(ps)
  const days = new Set(ps.map((x) => dayOf(x.t)))
  let cover = ps[ps.length >> 1]
  let coverScore = -1
  for (const x of ps) {
    const s = (x.fav ? 10 : 0) + x.rating
    if (s > coverScore) {
      cover = x
      coverScore = s
    }
  }
  if (coverScore <= 0) cover = ps[ps.length >> 1]
  const t = titleFor(kind, ps, p)
  return {
    kind,
    photoIds: ps.map((x) => x.id),
    start: ps[0].t,
    end: ps[ps.length - 1].t,
    dayCount: days.size,
    title: t.title,
    placeName: t.placeName,
    countryCc: t.countryCc,
    centerLat: center?.lat ?? null,
    centerLon: center?.lon ?? null,
    distanceKm: center && p.home ? Math.round(haversineKm(p.home.lat, p.home.lon, center.lat, center.lon)) : null,
    coverId: cover.id
  }
}

/** Compute events/trips for photos (any order; sorted here by time, then id). */
export function computeEvents(input: EvPhoto[], p: EventParams): ComputedEvent[] {
  const photos = [...input].sort((a, b) => a.t - b.t || a.id - b.id)
  const segs: Seg[] = split(photos, p).map((ps) => {
    const center = centerOf(ps)
    const away = !!center && !!p.home && haversineKm(p.home.lat, p.home.lon, center.lat, center.lon) >= p.tripKm
    return { photos: ps, center, away }
  })
  const out: ComputedEvent[] = []
  let i = 0
  while (i < segs.length) {
    if (!segs[i].away) {
      if (segs[i].photos.length >= MIN_PHOTOS) out.push(build('event', segs[i].photos, p))
      i++
      continue
    }
    // Extend a trip over away segments and GPS-less segments in between, while gaps stay short.
    let j = i
    let lastAway = i
    while (j + 1 < segs.length) {
      const next = segs[j + 1]
      const gap = next.photos[0].t - segs[j].photos[segs[j].photos.length - 1].t
      if (gap > TRIP_GAP_MS || (next.center && !next.away)) break
      j++
      if (next.away) lastAway = j
    }
    const run = segs.slice(i, lastAway + 1)
    const ps = run.flatMap((s) => s.photos)
    const days = new Set(ps.map((x) => dayOf(x.t)))
    const awaySegs = run.filter((s) => s.away).length
    if (days.size >= 2 || awaySegs >= 2) {
      out.push(build('trip', ps, p))
    } else {
      for (const s of run) if (s.photos.length >= MIN_PHOTOS) out.push(build('event', s.photos, p))
    }
    i = lastAway + 1
  }
  return out
}
