import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { and, type RuleNode, type Source } from '../src/shared/query'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { builtinRule, compileRule } from '../src/core/rules-sql'
import {
  builtinSearches,
  builtinTarget,
  lastMonth,
  refKey,
  renameSaved,
  savedTarget,
  wallDay,
  weekBounds,
  type RelativeContext,
  type SavedSearch,
  type SearchTarget
} from '../src/renderer/src/features/goto/saved'

const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
/** Wednesday 8 Jan 2025, 15:00 local. */
const NOW = new Date(2025, 0, 8, 15, 0)
const ctx = (over: Partial<RelativeContext> = {}): RelativeContext => ({ now: NOW, lastImport: null, people: [], ...over })

describe('relative date bounds', () => {
  it('uses the wall-clock date as "local as UTC"', () => {
    expect(wallDay(NOW)).toEqual({ y: 2025, m: 1, d: 8, midnight: Date.UTC(2025, 0, 8), weekday: 2 })
  })
  it('steps back to the previous month across the year boundary', () => {
    expect(lastMonth(NOW)).toEqual({ y: 2024, m: 12 })
    expect(lastMonth(new Date(2025, 6, 31))).toEqual({ y: 2025, m: 6 })
  })
  it('bounds the ISO week (Monday start), including Sunday and Monday themselves', () => {
    expect(weekBounds(NOW).map(iso)).toEqual(['2025-01-06', '2025-01-13'])
    expect(weekBounds(new Date(2025, 0, 12, 23, 59)).map(iso)).toEqual(['2025-01-06', '2025-01-13'])
    expect(weekBounds(new Date(2025, 0, 6, 0, 0)).map(iso)).toEqual(['2025-01-06', '2025-01-13'])
    // A week spanning the new year.
    expect(weekBounds(new Date(2025, 0, 1)).map(iso)).toEqual(['2024-12-30', '2025-01-06'])
  })
})

describe('built-in relative searches', () => {
  it('generates rules computed at open time', () => {
    expect(builtinTarget({ kind: 'builtin', key: 'rated_last_month' }, ctx())).toMatchObject({
      source: { kind: 'builtin', key: 'all' },
      rules: and({ field: 'rating', cmp: '>=', value: 4 }, { field: 'taken', cmp: 'month', value: '2024-12' })
    })
    expect(builtinTarget({ kind: 'builtin', key: 'picks_week' }, ctx())).toMatchObject({
      source: { kind: 'builtin', key: 'picks' },
      rules: and({ field: 'taken', cmp: '>=', value: Date.UTC(2025, 0, 6) }, { field: 'taken', cmp: '<', value: Date.UTC(2025, 0, 13) })
    })
    expect(builtinTarget({ kind: 'builtin', key: 'videos_year' }, ctx())).toMatchObject({
      source: { kind: 'builtin', key: 'videos' },
      rules: { field: 'taken', cmp: 'year', value: 2025 }
    })
    expect(builtinTarget({ kind: 'builtin', key: 'person_year', person: { id: 7, name: 'Anna' } }, ctx())).toEqual({
      source: { kind: 'person', id: 7 },
      rules: { field: 'taken', cmp: 'year', value: 2025 },
      text: '',
      label: 'Anna · 2025'
    })
    // Same reference, later date → different rules (nothing is frozen at save time).
    const later = builtinTarget({ kind: 'builtin', key: 'rated_last_month' }, ctx({ now: new Date(2025, 4, 2) }))
    expect(later?.rules).toEqual(and({ field: 'rating', cmp: '>=', value: 4 }, { field: 'taken', cmp: 'month', value: '2025-4' }))
  })

  it('needs an import for "unrated from last import" and a person for the template', () => {
    expect(builtinTarget({ kind: 'builtin', key: 'unrated_last_import' }, ctx())).toBeNull()
    expect(builtinTarget({ kind: 'builtin', key: 'person_year' }, ctx())).toBeNull()
    const imp = { start: 1000, end: 5000, count: 3 }
    expect(builtinTarget({ kind: 'builtin', key: 'unrated_last_import' }, ctx({ lastImport: imp }))).toMatchObject({
      source: { kind: 'builtin', key: 'unrated' },
      rules: and({ field: 'imported', cmp: '>=', value: 1000 }, { field: 'imported', cmp: '<=', value: 5000 })
    })
  })

  it('lists the offered searches with the person template expanded', () => {
    const names = (c: RelativeContext) => builtinSearches(c).map((b) => b.name)
    expect(names(ctx())).toEqual(['Rated 4★+ from last month', 'Picks this week', 'Videos this year'])
    const full = builtinSearches(
      ctx({
        lastImport: { start: 1, end: 2, count: 12 },
        people: [
          { id: 1, name: 'Anna' },
          { id: 2, name: 'Ben' }
        ]
      })
    )
    expect(full.map((b) => b.name)).toEqual([
      'Rated 4★+ from last month',
      'Picks this week',
      'Unrated from last import',
      'Videos this year',
      'Photos of Anna this year',
      'Photos of Ben this year'
    ])
    expect(full[2].sub).toMatch(/^12 added /)
    expect(new Set(full.map((b) => refKey(b.ref))).size).toBe(full.length)
  })

  it('selects the right photos when compiled against a catalog', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    migrate(
      db,
      loadMigrations().filter((m) => m.version < 9000)
    )
    core.sql = new Sql(db)
    let n = 0
    const add = (taken: number, o: { rating?: number; flag?: 'pick' | 'reject'; video?: boolean; imported?: number } = {}) =>
      Number(
        db
          .prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at, taken_local, rating, flag) VALUES (?, ?, 'jpeg', ?, 0, ?, ?, ?)`)
          .run(`u${++n}`, o.video ? 'video' : 'image', o.imported ?? 0, taken, o.rating ?? 0, o.flag ?? null).lastInsertRowid
      )
    const sourceRule = (s: Source): RuleNode | null =>
      s.kind === 'builtin' ? builtinRule(s.key) : s.kind === 'person' ? { field: 'person', cmp: 'has', value: [s.id] } : null
    const run = (t: SearchTarget | null): number[] => {
      const parts = [sourceRule(t!.source), t!.rules].filter((r): r is RuleNode => r !== null)
      const c = compileRule(and(...parts))
      return (db.prepare(`SELECT p.id FROM photos p WHERE p.hidden = 0 AND (${c.sql}) ORDER BY p.id`).all(...c.params) as { id: number }[]).map((r) => r.id)
    }

    const dec4 = add(Date.UTC(2024, 11, 31, 23, 59), { rating: 4 })
    add(Date.UTC(2024, 11, 15), { rating: 3 })
    add(Date.UTC(2025, 0, 1), { rating: 5 })
    const pickMon = add(Date.UTC(2025, 0, 6, 0, 0), { flag: 'pick' })
    add(Date.UTC(2025, 0, 5, 23, 59), { flag: 'pick' })
    const vid = add(Date.UTC(2025, 0, 2), { video: true })
    add(Date.UTC(2024, 5, 1), { video: true })
    const T = 1_700_000_000_000
    const fresh = add(Date.UTC(2023, 0, 1), { imported: T + 1 })
    add(Date.UTC(2023, 0, 1), { imported: T + 2, rating: 2 })
    add(Date.UTC(2023, 0, 1), { imported: T + 3, flag: 'reject' })
    add(Date.UTC(2023, 0, 1), { imported: T - 3_600_000 })

    expect(run(builtinTarget({ kind: 'builtin', key: 'rated_last_month' }, ctx()))).toEqual([dec4])
    expect(run(builtinTarget({ kind: 'builtin', key: 'picks_week' }, ctx()))).toEqual([pickMon])
    expect(run(builtinTarget({ kind: 'builtin', key: 'videos_year' }, ctx()))).toEqual([vid])
    expect(run(builtinTarget({ kind: 'builtin', key: 'unrated_last_import' }, ctx({ lastImport: { start: T + 1, end: T + 3, count: 3 } })))).toEqual([fresh])

    const pid = Number(db.prepare(`INSERT INTO people(uuid, name, name_fold, created_at, updated_at) VALUES ('p', 'Anna', 'anna', 0, 0)`).run().lastInsertRowid)
    db.prepare('INSERT INTO photo_people(photo_id, person_id) VALUES (?, ?), (?, ?)').run(vid, pid, dec4, pid)
    expect(run(builtinTarget({ kind: 'builtin', key: 'person_year', person: { id: pid, name: 'Anna' } }, ctx()))).toEqual([vid])
  })
})

describe('user saved searches', () => {
  const s: SavedSearch = {
    id: 'a',
    name: 'Beach',
    smartId: 4,
    source: { kind: 'semantic', text: 'beach at sunset' },
    rules: { field: 'rating', cmp: '>=', value: 3 },
    text: 'italy',
    createdAt: 0
  }
  it('opens the backing smart album while it exists, else the stored state', () => {
    expect(savedTarget(s, new Set([4]))).toEqual({ source: { kind: 'smart', id: 4 }, rules: null, text: '', label: 'Beach' })
    expect(savedTarget(s, new Set())).toEqual({ source: s.source, rules: s.rules, text: 'italy', label: 'Beach' })
    expect(savedTarget({ ...s, smartId: null }, new Set([4])).source).toEqual(s.source)
  })
  it('renames by id, trimming and ignoring blank names', () => {
    const list = [s, { ...s, id: 'b', name: 'Other' }]
    expect(renameSaved(list, 'a', '  Sea  ').map((x) => x.name)).toEqual(['Sea', 'Other'])
    expect(renameSaved(list, 'a', '   ')).toBe(list)
    expect(renameSaved(list, 'zz', 'X').map((x) => x.name)).toEqual(['Beach', 'Other'])
    expect(refKey({ kind: 'user', id: 'a' })).toBe('saved:a')
  })
})
