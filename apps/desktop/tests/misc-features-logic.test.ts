import { describe, expect, it } from 'vitest'
import { getLocale } from '@shared/i18n'
import type { DupKindStats } from '@shared/contract/dupes'
import { PAGE, appendGroups, idsFromKey, idsParam, pageWindow, pruneChecked, reclaimable, toggled } from '../src/renderer/src/features/dupes/logic'
import { KEEP_DAYS, daysLeft, fmtAgo, folderOf, pruneSelection, rangeIds } from '../src/renderer/src/features/trash/logic'
import { eventDates, eventsByYear } from '../src/renderer/src/features/events/format'
import { dayDate, localToday } from '../src/renderer/src/features/memories/day'

const DAY = 86_400_000
const group = (id: number) => ({ id })

describe('dupes view logic', () => {
  it('accepts only numeric id lists as photoIds', () => {
    expect(idsParam([1, 2])).toEqual([1, 2])
    expect(idsParam([])).toEqual([])
    expect(idsParam([1, '2'])).toBeUndefined()
    expect(idsParam('1')).toBeUndefined()
    expect(idsParam(undefined)).toBeUndefined()
  })

  it('round-trips the id key', () => {
    for (const ids of [undefined, [], [7], [3, 1, 2]]) expect(idsFromKey(ids?.join(','))).toEqual(ids)
  })

  it('pages: reset and more fetch a page, refresh re-reads what is shown', () => {
    expect(pageWindow('reset', 120)).toEqual({ from: 0, want: PAGE })
    expect(pageWindow('more', 120)).toEqual({ from: 120, want: PAGE })
    expect(pageWindow('refresh', 120)).toEqual({ from: 0, want: 120 })
    expect(pageWindow('refresh', 3)).toEqual({ from: 0, want: PAGE })
  })

  it('appends pages without duplicating groups', () => {
    expect(appendGroups([group(1), group(2)], [group(2), group(3)]).map((g) => g.id)).toEqual([1, 2, 3])
  })

  it('prunes and toggles checked groups', () => {
    expect([...pruneChecked(new Set([1, 2, 9]), [group(1), group(9)])]).toEqual([1, 9])
    const base = new Set([1])
    expect([...toggled(base, 2, true)]).toEqual([1, 2])
    expect([...toggled(base, 1, false)]).toEqual([])
    expect([...base]).toEqual([1])
  })

  it('reclaimable: one kind, or the largest across kinds', () => {
    const stats = (bytes: number): DupKindStats => ({ groups: 1, photos: 2, reclaimable: bytes })
    const summary = { kinds: { exact: stats(10), size: stats(30), content: stats(20), near: stats(5) } }
    expect(reclaimable(null, undefined)).toBe(0)
    expect(reclaimable(summary, 'content')).toBe(20)
    expect(reclaimable(summary, undefined)).toBe(30)
  })
})

describe('trash view logic', () => {
  const now = Date.UTC(2026, 10, 15, 12)

  it('formats deletion age', () => {
    expect(fmtAgo(now - 1000, now)).toBe('Today')
    expect(fmtAgo(now + DAY, now)).toBe('Today')
    expect(fmtAgo(now - DAY, now)).toBe('Yesterday')
    expect(fmtAgo(now - 5 * DAY - 10, now)).toBe('5 days ago')
  })

  it('counts days left, never negative', () => {
    expect(daysLeft(now, now)).toBe(KEEP_DAYS)
    expect(daysLeft(now - 29 * DAY, now)).toBe(1)
    expect(daysLeft(now - 40 * DAY, now)).toBe(0)
  })

  it('derives the original folder', () => {
    expect(folderOf({ originalPath: '/Users/a/Pictures/x.jpg', name: 'x.jpg' })).toBe('/Users/a/Pictures')
    expect(folderOf({ originalPath: '/x.jpg', name: 'x.jpg' })).toBe('')
  })

  it('selects ranges in either direction and prunes gone items', () => {
    const items = [{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }]
    expect([...rangeIds(items, 1, 3)]).toEqual([11, 12, 13])
    expect([...rangeIds(items, 2, 0)]).toEqual([10, 11, 12])
    expect([...pruneSelection(new Set([10, 99]), items)]).toEqual([10])
  })
})

describe('events format', () => {
  it('groups events by start year in list order', () => {
    const e = (id: number, y: number) => ({ id, start: Date.UTC(y, 5, 1) })
    expect(eventsByYear([e(1, 2025), e(2, 2025), e(3, 2023)]).map(([y, list]) => [y, list.map((x) => x.id)])).toEqual([
      [2025, [1, 2]],
      [2023, [3]]
    ])
  })

  it('shows one day for events within a (4 am-shifted) day, else a range', () => {
    const fmt = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    const evening = Date.UTC(2025, 4, 10, 20)
    const night = Date.UTC(2025, 4, 11, 2)
    expect(eventDates({ start: evening, end: night })).toBe(fmt.format(new Date(Date.UTC(2025, 4, 10))))
    expect(eventDates({ start: evening, end: Date.UTC(2025, 4, 13, 12) })).not.toBe(fmt.format(new Date(Date.UTC(2025, 4, 10))))
  })
})

describe('memories day', () => {
  it('formats and parses local calendar days', () => {
    expect(localToday(new Date(2025, 0, 5, 23, 30))).toBe('2025-01-05')
    const d = dayDate('2025-01-05')
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2025, 0, 5, 0])
    expect(localToday(dayDate('2024-02-29'))).toBe('2024-02-29')
  })
})
