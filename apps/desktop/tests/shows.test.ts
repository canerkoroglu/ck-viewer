import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RuleNode } from '@shared/query'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { compileRule } from '../src/core/rules-sql'
import { drainFts } from '../src/core/fts'
import { handlers, init } from '../src/core/features/shows'
import { importFromFile, readDetails } from '../src/core/shows/store'
import { undo, redo } from '../src/core/undo'

/** Event details ("Shows"): bulk edit with one undo step, capture-date default, sidebar groups, autocomplete, FTS. */

const APP = join(__dirname, '..')
let db: Database.Database
const ctx = { signal: new AbortController().signal }
const count = (rule: RuleNode) => {
  const c = compileRule(rule)
  return (db.prepare(`SELECT count(*) n FROM photos p WHERE ${c.sql}`).get(...c.params) as { n: number }).n // count(*) row
}
const text = (q: string) => {
  drainFts()
  return count({ field: 'text', cmp: 'has', value: q })
}
// user_rev row of a known photo
const rev = (id: number) => (db.prepare('SELECT user_rev FROM photos WHERE id = ?').get(id) as { user_rev: number }).user_rev

beforeAll(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const names = readdirSync(join(APP, 'migrations')).filter((f) => f.endsWith('.sql') && !f.startsWith('9999_'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))))
  core.sql = new Sql(db)
  db.exec(`
    INSERT INTO events(id, kind, title, start_local, end_local, photo_count, created_at)
      VALUES (1, 'event', 'Concert night', ${Date.UTC(2026, 10, 17, 20)}, ${Date.UTC(2026, 10, 17, 23)}, 3, 0);
    INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at, taken_local, event_id) VALUES
      (1, 'a', 'image', 'jpg', 0, 0, ${Date.UTC(2026, 10, 17, 21, 5)}, 1),
      (2, 'b', 'image', 'jpg', 0, 0, ${Date.UTC(2026, 10, 17, 21, 30)}, 1),
      (3, 'c', 'image', 'jpg', 0, 0, ${Date.UTC(2026, 10, 17, 22, 0)}, 1),
      (4, 'd', 'image', 'jpg', 0, 0, NULL, NULL);
  `)
  init()
})

describe('event details (Shows)', () => {
  it('bulk apply sets only the given fields, fills the capture date, and undoes / redoes as one step', async () => {
    const r = await handlers['shows.set']!(
      { sel: { include: [1, 2, 4] }, type: 'concert', name: '  Şebnem   Ferah ', cast: ['Şebnem Ferah', 'şebnem ferah', 'Işık Kaya'], fillDate: true },
      ctx
    )
    expect(r).toMatchObject({ count: 3, undoable: true })
    expect(readDetails(db, 1)).toEqual({
      type: 'concert',
      name: 'Şebnem Ferah',
      cast: ['Şebnem Ferah', 'Işık Kaya'],
      date: '2026-11-17',
      venue: null,
      city: null,
      country: null
    })
    expect(readDetails(db, 4)?.date).toBeNull() // no capture time
    // XMP fields changed → user edit (sidecar sync).
    expect(rev(1)).toBe(1)
    // Second apply: only the venue/city typed in the multi editor; the rest stays.
    await handlers['shows.set']!({ sel: { include: [1, 2] }, venue: 'Küçük Çiftlik Park', city: 'İSTANBUL', country: 'tr' }, ctx)
    expect(readDetails(db, 2)).toMatchObject({ name: 'Şebnem Ferah', venue: 'Küçük Çiftlik Park', city: 'İSTANBUL', country: 'TR', date: '2026-11-17' })
    // A catalog-only change (type) is no XMP edit.
    const before = rev(2)
    await handlers['shows.set']!({ sel: { include: [2] }, type: 'festival' }, ctx)
    expect(rev(2)).toBe(before)

    await undo()
    expect(readDetails(db, 2)?.type).toBe('concert')
    await undo()
    expect(readDetails(db, 1)?.venue).toBeNull()
    expect(readDetails(db, 4)?.name).toBe('Şebnem Ferah')
    await undo()
    expect(readDetails(db, 1)).toBeNull()
    expect(readDetails(db, 4)).toBeNull()
    expect(db.prepare('SELECT count(*) n FROM photo_event_cast').get()).toEqual({ n: 0 })
    await redo()
    await redo()
    expect(readDetails(db, 1)).toMatchObject({ name: 'Şebnem Ferah', venue: 'Küçük Çiftlik Park', cast: ['Şebnem Ferah', 'Işık Kaya'] })
  })

  it('applies one photo’s details to every photo of its automatic event', async () => {
    const r = await handlers['shows.applyToEvent']!({ photoId: 1 }, ctx)
    expect(r.count).toBe(1) // photo 3 (1 and 2 already match)
    expect(readDetails(db, 3)).toEqual(readDetails(db, 1))
    await undo()
    expect(readDetails(db, 3)).toBeNull()
    await redo()
  })

  it('groups the Shows sidebar by name + date + venue and suggests existing values, Turkish-insensitively', async () => {
    await handlers['shows.set']!({ sel: { include: [4] }, name: 'Hamlet', type: 'theatre', city: 'Ankara', cast: [] }, ctx)
    const list = await handlers['shows.list']!({}, ctx)
    expect(list.total).toBe(2)
    expect(list.items).toEqual([
      { name: 'Şebnem Ferah', date: '2026-11-17', venue: 'Küçük Çiftlik Park', city: 'İSTANBUL', type: 'concert', count: 3 },
      { name: 'Hamlet', date: null, venue: null, city: 'Ankara', type: 'theatre', count: 1 }
    ])
    expect(await handlers['shows.suggest']!({ field: 'name', q: 'sebn' }, ctx)).toEqual(['Şebnem Ferah'])
    expect(await handlers['shows.suggest']!({ field: 'venue', q: 'KUCUK' }, ctx)).toEqual(['Küçük Çiftlik Park'])
    expect(await handlers['shows.suggest']!({ field: 'city', q: 'istan' }, ctx)).toEqual(['İSTANBUL'])
    expect(await handlers['shows.suggest']!({ field: 'cast', q: 'isik' }, ctx)).toEqual(['Işık Kaya'])
    expect(await handlers['shows.suggest']!({ field: 'country', q: 'tr' }, ctx)).toEqual(['TR'])
  })

  it('free-text search finds event name, cast, venue and city without Turkish letters', () => {
    expect(text('sebnem')).toBe(3)
    expect(text('istanbul')).toBe(3)
    expect(text('KUCUK CIFTLIK')).toBe(3)
    expect(text('isik')).toBe(3)
    expect(text('Işık')).toBe(3)
    expect(text('ŞEBNEM')).toBe(3)
    expect(text('hamlet ankara')).toBe(1)
  })

  it('imports event fields from the file only into empty catalog fields (sidecar wins)', () => {
    importFromFile(4, {
      embedded: { event: 'Old name', cast: ['Embedded Actor'], venue: 'Devlet Tiyatrosu', city: 'Izmir', country: 'Turkey', countryCode: 'TR' },
      sidecar: { event: null, cast: ['Haluk Bilginer'], venue: null, city: null, country: null, countryCode: null }
    })
    expect(readDetails(db, 4)).toMatchObject({ name: 'Hamlet', cast: ['Haluk Bilginer'], venue: 'Devlet Tiyatrosu', city: 'Ankara', type: 'theatre' })
    expect(['TR', 'Turkey']).toContain(readDetails(db, 4)?.country)
  })
})
