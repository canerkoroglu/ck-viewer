import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import type { EventDTO } from '../src/shared/contract/events'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { compileRule } from '../src/core/rules-sql'
import { anniversary, candidateYears, isLeap, lastYearWindow, monthWindow, onThisDayWindow, parseDay } from '../src/core/memories/dates'
import { coverScore, pickCovers, rankPeople, type CoverCandidate } from '../src/core/memories/rank'
import { lastImportSession, locatePhotos, memoriesHome } from '../src/core/memories/home'

const D = 86_400_000
const at = (y: number, m: number, d: number, h = 12, min = 0) => Date.UTC(y, m - 1, d, h, min)
const iso = (t: number) => new Date(t).toISOString().slice(0, 16)

describe('on this day windows', () => {
  it('covers the anniversary ± 1 day, end exclusive', () => {
    const [a, b] = onThisDayWindow(parseDay('2025-05-12'), 2022)
    expect(iso(a)).toBe('2022-05-11T00:00')
    expect(iso(b)).toBe('2022-05-14T00:00')
    expect(b - a).toBe(3 * D)
  })

  it('maps Feb 29 to Feb 28 in common years and keeps it in leap years', () => {
    const leap = parseDay('2024-02-29')
    expect(isLeap(2024) && !isLeap(2023) && !isLeap(1900) && isLeap(2000)).toBe(true)
    expect(iso(anniversary(leap, 2023))).toBe('2023-02-28T00:00')
    expect(iso(anniversary(leap, 2020))).toBe('2020-02-29T00:00')
    const [a, b] = onThisDayWindow(leap, 2023)
    expect([iso(a), iso(b)]).toEqual(['2023-02-27T00:00', '2023-03-02T00:00'])
    // Mar 1 reaches back to Feb 29 in a leap year, Feb 28 otherwise.
    expect(iso(onThisDayWindow(parseDay('2025-03-01'), 2024)[0])).toBe('2024-02-29T00:00')
    expect(iso(onThisDayWindow(parseDay('2024-03-01'), 2023)[0])).toBe('2023-02-28T00:00')
  })

  it('wraps around the year boundary', () => {
    const jan1 = onThisDayWindow(parseDay('2025-01-01'), 2024)
    expect([iso(jan1[0]), iso(jan1[1])]).toEqual(['2023-12-31T00:00', '2024-01-03T00:00'])
    const dec31 = onThisDayWindow(parseDay('2024-12-31'), 2023)
    expect([iso(dec31[0]), iso(dec31[1])]).toEqual(['2023-12-30T00:00', '2024-01-02T00:00'])
  })

  it('computes month and last-12-months bounds', () => {
    const [a, b] = monthWindow(parseDay('2025-12-05'), 2023)
    expect([iso(a), iso(b)]).toEqual(['2023-12-01T00:00', '2024-01-01T00:00'])
    const [c, d] = lastYearWindow(parseDay('2025-05-12'))
    expect([iso(c), iso(d)]).toEqual(['2024-05-13T00:00', '2025-05-13T00:00'])
  })

  it('lists previous years that can hold photos, newest first', () => {
    const today = parseDay('2025-01-01')
    // 2021's window (Dec 31 2020 – Jan 2 2021) and January 2021 are both before the oldest photo.
    expect(candidateYears(today, at(2021, 6, 1), at(2024, 12, 31))).toEqual([2024, 2023, 2022])
    // Dec 31 2020 is inside the Jan 1 2021 window.
    expect(candidateYears(today, at(2020, 12, 31), at(2022, 1, 1))).toEqual([2022, 2021])
    // Nothing older than the library, nothing past its newest photo.
    expect(candidateYears(parseDay('2025-06-01'), at(2023, 7, 1), at(2023, 8, 1))).toEqual([])
  })
})

describe('memories ranking', () => {
  const c = (id: number, over: Partial<CoverCandidate>): CoverCandidate => ({
    id,
    tv: 2,
    t: id * 3_600_000,
    rating: 0,
    pick: false,
    favorite: false,
    blur: 100,
    ...over
  })

  it('scores picks > favorites > stars > sharpness', () => {
    expect(coverScore(c(1, { pick: true }))).toBeGreaterThan(coverScore(c(2, { favorite: true, rating: 3 })))
    expect(coverScore(c(1, { favorite: true }))).toBeGreaterThan(coverScore(c(2, { rating: 3, blur: 5000 })))
    expect(coverScore(c(1, { rating: 2, blur: 0 }))).toBeGreaterThan(coverScore(c(2, { rating: 1, blur: 1e6 })))
    expect(coverScore(c(1, { blur: 900 }))).toBeGreaterThan(coverScore(c(2, { blur: 20 })))
  })

  it('spreads covers in time before falling back to the next best of a burst', () => {
    const burst = [1, 2, 3].map((i) => c(i, { t: at(2024, 5, 1, 10, i), rating: 5 }))
    const others = [c(10, { t: at(2024, 5, 1, 14), rating: 2 }), c(11, { t: at(2024, 5, 1, 18), rating: 1 })]
    expect(pickCovers([...burst, ...others]).map((x) => x.id)).toEqual([1, 10, 11, 2])
    expect(pickCovers(burst, 2).map((x) => x.id)).toEqual([1, 2])
    expect(pickCovers([])).toEqual([])
  })

  it('ranks people by recent photo count, decayed by staleness', () => {
    const end = at(2025, 5, 13, 0)
    const ranked = rankPeople(
      [
        { id: 1, name: 'Old friend', count: 40, last: end - 300 * D },
        { id: 2, name: 'Partner', count: 30, last: end - 2 * D },
        { id: 3, name: 'Colleague', count: 3, last: end - D },
        { id: 4, name: 'Anna', count: 3, last: end - D }
      ],
      end,
      3
    )
    expect(ranked.map((r) => r.id)).toEqual([2, 1, 4])
  })
})

describe('memories.home on a catalog', () => {
  let uuid = 0
  function photo(
    taken: number,
    over: { rating?: number; flag?: 'pick' | 'reject'; hidden?: boolean; blur?: number; imported?: number; event?: number } = {}
  ): number {
    return Number(
      core.sql
        .q(
          `INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, rating, flag, hidden, blur_score, thumb_rev, event_id)
           VALUES (?, 'image', 'jpeg', ?, 0, ?, ?, ?, ?, ?, 2, ?)`
        )
        .run(`u${++uuid}`, over.imported ?? 0, taken, over.rating ?? 0, over.flag ?? null, over.hidden ? 1 : 0, over.blur ?? 100, over.event ?? null)
        .lastInsertRowid
    )
  }
  function person(name: string, hidden = false): number {
    return Number(
      core.sql
        .q(`INSERT INTO people(uuid, name, name_fold, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)`)
        .run(`p${++uuid}`, name, name.toLowerCase(), hidden ? 1 : 0).lastInsertRowid
    )
  }
  const tag = (personId: number, photoId: number) => core.sql.q('INSERT INTO photo_people(photo_id, person_id) VALUES (?, ?)').run(photoId, personId)
  /** Photos (not hidden) a card's rules select — must equal the card count. */
  const ruleCount = (rules: Parameters<typeof compileRule>[0]) => {
    const c = compileRule(rules)
    return (core.sql.db.prepare(`SELECT count(*) AS n FROM photos p WHERE p.hidden = 0 AND (${c.sql})`).get(...c.params) as { n: number }).n
  }

  beforeEach(() => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    // Unnumbered in-flight migrations (9999_*) of other slices are left out.
    migrate(
      db,
      loadMigrations().filter((m) => m.version < 9000)
    )
    core.sql = new Sql(db)
  })

  it('builds on this day, months, best of and people with consistent counts', () => {
    const in1 = photo(at(2024, 5, 11, 0, 0), { rating: 3 })
    const in2 = photo(at(2024, 5, 13, 23, 59), { rating: 5, blur: 800 })
    photo(at(2024, 5, 14, 0, 0)) // just past the window
    photo(at(2024, 5, 10, 23, 59)) // just before it
    const pick = photo(at(2024, 5, 20), { flag: 'pick' })
    const keep = photo(at(2022, 5, 12, 9), { flag: 'pick' })
    photo(at(2022, 5, 12, 10), { flag: 'reject', rating: 5 })
    photo(at(2023, 5, 12), { hidden: true })

    const h = memoriesHome('2025-05-12', [])
    expect(h.libraryCount).toBe(7)
    expect(h.onThisDay.map((c) => [c.yearsAgo, c.count, c.title])).toEqual([
      [1, 2, '1 year ago'],
      [3, 2, '3 years ago']
    ])
    expect(h.onThisDay[0].covers.map((c) => c.id)).toEqual([in2, in1])
    // Rejected shots never become covers.
    expect(h.onThisDay[1].covers.map((c) => c.id)).toEqual([keep])
    for (const c of h.onThisDay) expect(ruleCount(c.rules!)).toBe(c.count)
    expect(h.onThisDayAll?.count).toBe(4)
    expect(ruleCount(h.onThisDayAll!.rules!)).toBe(4)

    expect(h.months.map((c) => [c.source, c.count])).toEqual([
      [{ kind: 'year', year: 2024, month: 5 }, 5],
      [{ kind: 'year', year: 2022, month: 5 }, 2]
    ])
    // Best of the last 12 months: rated ≥ 4 or picked since 2024-05-13.
    expect(h.bestOf?.title).toBe('Best of the last 12 months')
    expect(h.bestOf?.count).toBe(2)
    expect(ruleCount(h.bestOf!.rules!)).toBe(2)
    expect(h.bestOf?.covers.map((c) => c.id)).toEqual([pick, in2])
    expect(h.people).toEqual([])
  })

  it('falls back to the newest photo year and ranks named, visible people', () => {
    const a = person('Anna')
    const b = person('Ben')
    const hidden = person('Hidden', true)
    const ids = [at(2019, 3, 1), at(2019, 6, 1), at(2019, 9, 1)].map((t) => photo(t, { rating: 4 }))
    ids.forEach((id) => tag(a, id))
    tag(b, ids[2])
    tag(hidden, ids[0])
    tag(hidden, ids[1])
    tag(hidden, ids[2])

    const h = memoriesHome('2025-05-12', [])
    expect(h.bestOf?.title).toBe('Best of 2019')
    expect(h.bestOf?.count).toBe(3)
    expect(h.people.map((p) => [p.title, p.count, p.source])).toEqual([
      ['Anna', 3, { kind: 'person', id: a }],
      ['Ben', 1, { kind: 'person', id: b }]
    ])
    expect(h.people[0].label).toBe('Anna · 2019')
  })

  it('shows recent events with enough photos, covers from their own photos', () => {
    core.sql
      .q(`INSERT INTO events(id, kind, title, start_local, end_local, photo_count, created_at) VALUES (1, 'trip', 'Trip to Italy', ?, ?, 3, 0)`)
      .run(at(2025, 5, 1), at(2025, 5, 5))
    const shots = [1, 2, 3].map((d) => photo(at(2025, 5, d), { event: 1, rating: d }))
    const ev = (id: number, photoCount: number): EventDTO => ({
      id,
      kind: 'trip',
      title: `Event ${id}`,
      userTitle: false,
      autoTitle: null,
      start: at(2025, 5, 1),
      end: at(2025, 5, 5),
      dayCount: 5,
      photoCount,
      coverPhotoId: null,
      coverTv: 0,
      countryCode: 'IT',
      country: 'Italy',
      placeName: null,
      center: null,
      distanceKm: 900
    })
    const h = memoriesHome('2025-05-12', [ev(1, 3), ev(2, 1)])
    expect(h.trips.map((t) => [t.source, t.count])).toEqual([[{ kind: 'event', id: 1 }, 3]])
    expect(h.trips[0].covers.map((c) => c.id)).toEqual([shots[2], shots[1], shots[0]])
  })

  it('returns an empty home for an empty library', () => {
    const h = memoriesHome('2025-05-12', [])
    expect(h).toMatchObject({ libraryCount: 0, onThisDay: [], onThisDayAll: null, months: [], people: [], bestOf: null })
  })

  it('finds the latest import session and photo coordinates', () => {
    expect(lastImportSession()).toBeNull()
    const T = Date.UTC(2025, 4, 12, 10)
    photo(at(2020, 1, 1), { imported: T - 5 * 3_600_000 })
    const s = [0, 10, 25, 50].map((m) => photo(at(2021, 1, 1), { imported: T + m * 60_000 }))
    expect(lastImportSession()).toEqual({ start: T, end: T + 50 * 60_000, count: 4 })
    core.sql.q(`INSERT INTO photo_location(photo_id, lat, lon, source) VALUES (?, 41.9, 12.5, 'exif')`).run(s[0])
    expect(locatePhotos([s[0], s[1]])).toEqual([{ id: s[0], lat: 41.9, lon: 12.5 }])
    expect(locatePhotos([])).toEqual([])
  })
})
