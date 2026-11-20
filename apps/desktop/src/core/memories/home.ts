import type { EventDTO } from '@shared/contract/events'
import type { ImportSessionDTO, MemoriesHomeDTO, MemoryCardDTO, PhotoPointDTO } from '@shared/contract/memories'
import { and, type RuleNode } from '@shared/query'
import { getLocale, t } from '@shared/i18n'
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

/** First column of an aggregate (`count(*)` always yields one row). */
const count = (sql: string, ...params: unknown[]): number => core.sql.val(sql, ...params) ?? 0

/** Visible photos taken in `[w[0], w[1])` (optionally narrowed by an extra condition such as BEST). */
const countInRange = (w: [number, number], extra = ''): number =>
  count(`SELECT count(*) AS n FROM photos p WHERE ${IN_RANGE}${extra && ` AND ${extra}`}`, w[0], w[1])

/** Pre-ranked cover candidates; `from` must alias photos as `p`. SQL is built from constants only (cached statements). */
const coverCandidates = (from: string, where: string, ...params: unknown[]): CoverCandidate[] =>
  toCandidates(core.sql.all<CoverRow>(`SELECT ${COVER_COLS} FROM ${from} WHERE ${where} ${COVER_TAIL}`, ...params))

const rangeRule = ([a, b]: [number, number]): RuleNode => and({ field: 'taken', cmp: '>=', value: a }, { field: 'taken', cmp: '<', value: b })

const ALL = { kind: 'builtin', key: 'all' } as const

function onThisDay(today: Ymd, years: number[]): { cards: MemoryCardDTO[]; all: MemoryCardDTO | null } {
  const cards: MemoryCardDTO[] = []
  const pool: CoverCandidate[] = []
  for (const y of years) {
    const w = onThisDayWindow(today, y)
    const n = countInRange(w)
    if (!n) continue
    const cands = coverCandidates('photos p', IN_RANGE, w[0], w[1])
    if (!cands.length) continue
    pool.push(...cands)
    const ago = today.y - y
    cards.push({
      key: `otd:${y}`,
      kind: 'on_this_day',
      title: t('core.memories.yearsAgo', { count: ago }),
      start: w[0],
      end: w[1],
      count: n,
      covers: pickCovers(cands),
      source: ALL,
      rules: rangeRule(w),
      label: t('core.memories.onThisDayYear', { year: String(y) }),
      yearsAgo: ago
    })
  }
  if (!cards.length) return { cards, all: null }
  const all: MemoryCardDTO = {
    key: 'otd:all',
    kind: 'on_this_day',
    title: t('core.memories.onThisDay'),
    start: cards[cards.length - 1].start,
    end: cards[0].end,
    count: cards.reduce((s, c) => s + c.count, 0),
    covers: pickCovers(pool),
    source: ALL,
    rules: cards.length === 1 ? cards[0].rules : { op: 'or', rules: cards.map((c) => c.rules!) },
    label: t('core.memories.onThisDay')
  }
  return { cards, all }
}

function months(today: Ymd, years: number[]): MemoryCardDTO[] {
  const out: MemoryCardDTO[] = []
  for (const y of years) {
    if (out.length >= MAX_YEARS) break
    const w = monthWindow(today, y)
    const n = countInRange(w)
    if (!n) continue
    const cands = coverCandidates('photos p', IN_RANGE, w[0], w[1])
    if (!cands.length) continue
    const title = new Intl.DateTimeFormat(getLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(w[0]))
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
    const cands = coverCandidates('photos p', 'p.event_id = ? AND p.hidden = 0', e.id)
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
  const rows = core.sql.all<PersonActivity>(
    `SELECT pe.id, pe.name, count(*) AS count, max(p.taken_local) AS last
       FROM photos p JOIN photo_people pp ON pp.photo_id = p.id JOIN people pe ON pe.id = pp.person_id
       WHERE ${IN_RANGE} AND pe.hidden = 0 AND pe.name <> ''
       GROUP BY pe.id`,
    w[0],
    w[1]
  )
  const out: MemoryCardDTO[] = []
  for (const r of rankPeople(rows, w[1])) {
    const cands = coverCandidates('photo_people pp JOIN photos p ON p.id = pp.photo_id', `pp.person_id = ? AND ${IN_RANGE}`, r.id, w[0], w[1])
    if (!cands.length) continue
    const faceId = core.sql.val<number | null>('SELECT cover_face_id AS f FROM people WHERE id = ?', r.id) ?? null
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
      label: year === null ? t('core.memories.personLastYear', { name: r.name }) : t('core.memories.personYear', { name: r.name, year: String(year) }),
      faceId
    })
  }
  return out
}

function bestOf(w: [number, number], year: number | null): MemoryCardDTO | null {
  const n = countInRange(w, BEST)
  if (!n) return null
  const cands = coverCandidates('photos p', `${IN_RANGE} AND ${BEST}`, w[0], w[1])
  if (!cands.length) return null
  const title = year === null ? t('core.memories.bestLastYear') : t('core.memories.bestOfYear', { year: String(year) })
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
  const lo = core.sql.val<number | null>('SELECT min(p.taken_local) AS v FROM photos p WHERE p.hidden = 0') ?? null
  const hi = core.sql.val<number | null>('SELECT max(p.taken_local) AS v FROM photos p WHERE p.hidden = 0') ?? null
  if (lo === null || hi === null) return { ...empty, trips: recentEvents(events) }
  const years = candidateYears(today, lo, hi)
  const otd = onThisDay(today, years)
  const recent = recentWindow(today, hi)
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
  for (const r of core.sql.q<{ t: number }>('SELECT imported_at AS t FROM photos ORDER BY imported_at DESC').iterate()) {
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
  return core.sql.all<PhotoPointDTO>(
    'SELECT photo_id AS id, lat, lon FROM photo_location WHERE photo_id IN (SELECT value FROM json_each(?))',
    JSON.stringify(ids)
  )
}
