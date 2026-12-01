import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RuleNode } from '@shared/query'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { compileRule } from '../src/core/rules-sql'
import { handlers } from '../src/core/features/labels'
import { handlers as photoHandlers } from '../src/core/features/photo'
import { SETTINGS_SCHEMA } from '@shared/contract'
import { tilesFor } from '../src/core/tiles'
import { undo } from '../src/core/undo'

/** Custom labels (RATE-05): CRUD, assignment with undo, `custom_label` rule field, tile names. */

const APP = join(__dirname, '..')
let db: Database.Database

const ctx = { signal: new AbortController().signal }
const count = (rule: RuleNode) => {
  const c = compileRule(rule)
  return (db.prepare(`SELECT count(*) n FROM photos p WHERE ${c.sql}`).get(...c.params) as { n: number }).n // count(*) row
}

beforeAll(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  // Every migration (tiles read columns from 0007/0008 and burst best shots from 0019).
  const names = readdirSync(join(APP, 'migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith('9999_'))
  migrate(db, loadMigrations(Object.fromEntries(names.map((f) => [f, readFileSync(join(APP, 'migrations', f), 'utf8')]))))
  core.sql = new Sql(db)
  db.exec(
    `INSERT INTO photos(id, uuid, media_type, format, imported_at, updated_at) VALUES (1, 'a', 'image', 'jpg', 0, 0), (2, 'b', 'image', 'jpg', 0, 0), (3, 'c', 'image', 'jpg', 0, 0)`
  )
})

describe('custom labels', () => {
  it('creates unique labels, assigns them (undoable), and filters photos by rule', async () => {
    const client = await handlers['labels.create']!({ name: 'Client A' }, ctx)
    const print = await handlers['labels.create']!({ name: 'To print' }, ctx)
    await expect(Promise.resolve().then(() => handlers['labels.create']!({ name: 'client a' }, ctx))).rejects.toThrow(/already exists/)

    await handlers['labels.assign']!({ sel: { include: [1, 2] }, id: client.id, on: true }, ctx)
    await handlers['labels.assign']!({ sel: { include: [2] }, id: print.id, on: true }, ctx)

    expect(count({ field: 'custom_label', cmp: 'has', value: ['client a'] })).toBe(2)
    expect(count({ field: 'custom_label', cmp: 'has', value: [print.id] })).toBe(1)
    expect(count({ field: 'custom_label', cmp: 'not_has', value: ['Client A'] })).toBe(1)
    expect(count({ field: 'custom_label', cmp: 'is_null', value: null })).toBe(1)
    expect(tilesFor([2]).get(2)?.cl?.sort()).toEqual(['Client A', 'To print'])

    await undo()
    expect(count({ field: 'custom_label', cmp: 'has', value: [print.id] })).toBe(0)

    await handlers['labels.rename']!({ id: client.id, name: 'Client B' }, ctx)
    expect(count({ field: 'custom_label', cmp: 'has', value: ['Client B'] })).toBe(2)
    await handlers['labels.delete']!({ id: client.id }, ctx)
    expect(count({ field: 'custom_label', cmp: 'not_null', value: null })).toBe(0)
    expect((await handlers['labels.list']!({}, ctx)).map((l) => l.name)).toEqual(['To print'])
  })
})

describe('colour label names (RATE-02) and text edits (META-04)', () => {
  it('rejects colour label names that differ only in case', () => {
    const names = { red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' }
    expect(SETTINGS_SCHEMA['metadata.labelNames'].safeParse(names).success).toBe(true)
    expect(SETTINGS_SCHEMA['metadata.labelNames'].safeParse({ ...names, purple: ' blue' }).success).toBe(false)
  })

  it('undoes a multi-field text edit with one undo', async () => {
    const text = () => db.prepare('SELECT title, caption FROM photos WHERE id IN (1, 2) ORDER BY id').all()
    await photoHandlers['photo.setText']!({ sel: { include: [1, 2] }, title: 'T', caption: 'C' }, ctx)
    expect(text()).toEqual([
      { title: 'T', caption: 'C' },
      { title: 'T', caption: 'C' }
    ])
    await undo()
    expect(text()).toEqual([
      { title: null, caption: null },
      { title: null, caption: null }
    ])
  })
})
