import type { EventDTO } from '@shared/contract/events'
import type { ImportSessionDTO, MemoriesHomeDTO, MemoryCardDTO, PhotoPointDTO } from '@shared/contract/memories'
import { and, type RuleNode } from '@shared/query'
import { core } from '../ctx'
import { candidateYears, lastYearWindow, monthWindow, onThisDayWindow, parseDay, type Ymd } from './dates'
import { pickCovers, rankPeople, type CoverCandidate, type PersonActivity } from './rank'

/**
 * "For You" home: every section is a handful of range scans on ix_photos_taken (partial index WHERE hidden = 0,
 * so every query repeats `p.hidden = 0`) — no full-table strftime pass, fast on 100k+ photos.
 */

const COVER_COLS = `p.id, p.thumb_rev AS tv, p.taken_local AS t, p.rating, coalesce(p.flag = 'pick', 0) AS pick, p.favorite, p.blur_score AS blur`
/** Pre-ranks candidates in SQL; pickCovers does the final choice (time spread). */
const COVER_TAIL = `AND coalesce(p.flag, '') <> 'reject' ORDER BY coalesce(p.flag = 'pick', 0) DESC, p.favorite DESC, p.rating DESC, coalesce(p.blur_score, 0) DESC, p.id LIMIT 24`
const IN_RANGE = 'p.hidden = 0 AND p.taken_local >= ? AND p.taken_local < ?'
const BEST = `(p.rating >= 4 OR p.flag = 'pick')`
const MAX_YEARS = 8
const MAX_EVENTS = 6
const MIN_EVENT_PHOTOS = 3

interface CoverRow {
  id: number
  tv: number
  t: number
  rating: number
  pick: number
  favorite: number
  blur: number | null
}

const toCandidates = (rows: CoverRow[]): CoverCandidate[] =>
  rows.map((r) => ({ id: r.id, tv: r.tv, t: r.t, rating: r.rating, pick: r.pick === 1, favorite: r.favorite === 1, blur: r.blur }))

const count = (sql: string, ...params: unknown[]): number => (core.sql.q(sql).get(...params) as { n: number }).n

const rangeRule = ([a, b]: [number, number]): RuleNode => and({ field: 'taken', cmp: '>=', value: a }, { field: 'taken', cmp: '<', value: b })

const ALL = { kind: 'builtin', key: 'all' } as const

const MONTH_FMT = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

function rangeCandidates(r: [number, number]): CoverCandidate[] {
  return toCandidates(core.sql.q(`SELECT ${COVER_COLS} FROM photos p WHERE ${IN_RANGE} ${COVER_TAIL}`).all(r[0], r[1]) as CoverRow[])
}

function onThisDay(today: Ymd, years: number[]): { cards: MemoryCardDTO[]; all: MemoryCardDTO | null } {
  const cards: MemoryCardDTO[] = []
  const pool: CoverCandidate[] = []
  for (const y of years) {
    const w = onThisDayWindow(today, y)
    const n = count(`SELECT count(*) AS n FROM photos p WHERE ${IN_RANGE}`, w[0], w[1])
    if (!n) continue
    const cands = rangeCandidates(w)
    if (!cands.length) continue
    pool.push(...cands)
    const ago = today.y - y
    cards.push({
      key: `otd:${y}`,
      kind: 'on_this_day',
      title: ago === 1 ? '1 year ago' : `${ago} years ago`,
      start: w[0],
      end: w[1],
      count: n,
      covers: pickCovers(cands),
      source: ALL,
      rules: rangeRule(w),
      label: `On this day · ${y}`,
      yearsAgo: ago
    })
  }
  if (!cards.length) return { cards, all: null }
  const all: MemoryCardDTO = {
    key: 'otd:all',
    kind: 'on_this_day',
    title: 'On this day',
    start: cards[cards.length - 1].start,
    end: cards[0].end,
    count: cards.reduce((s, c) => s + c.count, 0),
    covers: pickCovers(pool),
    source: ALL,
    rules: cards.length === 1 ? cards[0].rules : { op: 'or', rules: cards.map((c) => c.rules!) },
    label: 'On this day'
  }
  return { cards, all }
}

function months(today: Ymd, years: number[]): MemoryCardDTO[] {
  const out: MemoryCardDTO[] = []
  for (const y of years) {
    if (out.length >= MAX_YEARS) break
    const w = monthWindow(today, y)
    const n = count(`SELECT count(*) AS n FROM photos p WHERE ${IN_RANGE}`, w[0], w[1])
    if (!n) continue
    const cands = rangeCandidates(w)
    if (!cands.length) continue
    const title = MONTH_FMT.format(new Date(w[0]))
    out.push({
      key: `month:${y}`,
      kind: 'month',
      title,
      start: w[0],
      end: w[1],
      count: n,
      covers: pickCovers(cands),
      source: { kind: 'year', year: y, month: today.m },
      rules: null,
      label: title,
      yearsAgo: today.y - y
    })
  }
  return out
}

function recentEvents(list: EventDTO[]): MemoryCardDTO[] {
  const out: MemoryCardDTO[] = []
  for (const e of list) {
    if (out.length >= MAX_EVENTS) break
    if (e.photoCount < MIN_EVENT_PHOTOS) continue
    const cands = toCandidates(core.sql.q(`SELECT ${COVER_COLS} FROM photos p WHERE p.event_id = ? AND p.hidden = 0 ${COVER_TAIL}`).all(e.id) as CoverRow[])
    if (!cands.length) continue
    out.push({
      key: `event:${e.id}`,
      kind: 'event',
      title: e.title,
      start: e.start,
      end: e.end,
      count: e.photoCount,
      covers: pickCovers(cands),
      source: { kind: 'event', id: e.id },
      rules: null,
      label: e.title,
      event: e
    })
  }
  return out
}

/** The last 365 days, or — for a library with nothing that recent — the calendar year of its newest photo. */
function recentWindow(today: Ymd, maxTaken: number): { w: [number, number]; year: number | null } {
  const w = lastYearWindow(today)
  if (count(`SELECT count(*) AS n FROM (SELECT 1 FROM photos p WHERE ${IN_RANGE} LIMIT 1)`, w[0], w[1])) return { w, year: null }
  const y = new Date(maxTaken).getUTCFullYear()
  return { w: [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)], year: y }
}

function people(w: [number, number], year: number | null): MemoryCardDTO[] {
  const rows = core.sql
    .q(
      `SELECT pe.id, pe.name, count(*) AS count, max(p.taken_local) AS last
       FROM photos p JOIN photo_people pp ON pp.photo_id = p.id JOIN people pe ON pe.id = pp.person_id
       WHERE ${IN_RANGE} AND pe.hidden = 0 AND pe.name <> ''
       GROUP BY pe.id`
    )
    .all(w[0], w[1]) as PersonActivity[]
  const out: MemoryCardDTO[] = []
  for (const r of rankPeople(rows, w[1])) {
    const cands = toCandidates(
      core.sql
        .q(`SELECT ${COVER_COLS} FROM photo_people pp JOIN photos p ON p.id = pp.photo_id WHERE pp.person_id = ? AND ${IN_RANGE} ${COVER_TAIL}`)
        .all(r.id, w[0], w[1]) as CoverRow[]
    )
    if (!cands.length) continue
    const face = core.sql.q('SELECT cover_face_id AS f FROM people WHERE id = ?').get(r.id) as { f: number | null } | undefined
    out.push({
      key: `person:${r.id}`,
      kind: 'person',
      title: r.name,
      start: w[0],
      end: w[1],
      count: r.count,
      covers: pickCovers(cands),
      source: { kind: 'person', id: r.id },
      rules: rangeRule(w),
      label: year === null ? `${r.name} · last 12 months` : `${r.name} · ${year}`,
      faceId: face?.f ?? null
    })
  }
  return out
}

function bestOf(w: [number, number], year: number | null): MemoryCardDTO | null {
  const n = count(`SELECT count(*) AS n FROM photos p WHERE ${IN_RANGE} AND ${BEST}`, w[0], w[1])
  if (!n) return null
  const cands = toCandidates(core.sql.q(`SELECT ${COVER_COLS} FROM photos p WHERE ${IN_RANGE} AND ${BEST} ${COVER_TAIL}`).all(w[0], w[1]) as CoverRow[])
  if (!cands.length) return null
  const title = year === null ? 'Best of the last 12 months' : `Best of ${year}`
  return {
    key: 'best',
    kind: 'best',
    title,
    start: w[0],
    end: w[1],
    count: n,
    covers: pickCovers(cands),
    source: ALL,
    rules: and(
      {
        op: 'or',
        rules: [
          { field: 'rating', cmp: '>=', value: 4 },
          { field: 'flag', cmp: '=', value: 'pick' }
        ]
      },
      rangeRule(w)
    ),
    label: title
  }
}

/** Everything on the memories screen for the renderer's local date `today` (YYYY-MM-DD). */
export function memoriesHome(todayStr: string, events: EventDTO[]): MemoriesHomeDTO {
  const today = parseDay(todayStr)
  const libraryCount = count('SELECT count(*) AS n FROM photos p WHERE p.hidden = 0')
  const empty: MemoriesHomeDTO = { today: todayStr, onThisDay: [], onThisDayAll: null, trips: [], months: [], people: [], bestOf: null, libraryCount }
  // Separate min / max queries: each uses SQLite's single-aggregate index shortcut.
  const lo = core.sql.q('SELECT min(p.taken_local) AS v FROM photos p WHERE p.hidden = 0').get() as { v: number | null }
  const hi = core.sql.q('SELECT max(p.taken_local) AS v FROM photos p WHERE p.hidden = 0').get() as { v: number | null }
  if (lo.v === null || hi.v === null) return { ...empty, trips: recentEvents(events) }
  const years = candidateYears(today, lo.v, hi.v)
  const otd = onThisDay(today, years)
  const recent = recentWindow(today, hi.v)
  return {
    ...empty,
    onThisDay: otd.cards,
    onThisDayAll: otd.all,
    trips: recentEvents(events),
    months: months(today, years),
    people: people(recent.w, recent.year),
    bestOf: bestOf(recent.w, recent.year)
  }
}

/** Latest import session: walk imported_at newest-first until a gap longer than `gapMs`. */
export function lastImportSession(gapMs = 30 * 60_000): ImportSessionDTO | null {
  let end: number | null = null
  let start = 0
  let n = 0
  for (const r of core.sql.q('SELECT imported_at AS t FROM photos ORDER BY imported_at DESC').iterate() as Iterable<{ t: number }>) {
    if (end === null) end = r.t
    else if (start - r.t > gapMs) break
    start = r.t
    n++
  }
  return end === null ? null : { start, end, count: n }
}

/** Coordinates for hover sync (photos without a location are omitted). */
export function locatePhotos(ids: number[]): PhotoPointDTO[] {
  if (!ids.length) return []
  return core.sql
    .q('SELECT photo_id AS id, lat, lon FROM photo_location WHERE photo_id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids)) as PhotoPointDTO[]
}
