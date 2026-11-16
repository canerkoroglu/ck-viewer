import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RuleNode } from '@shared/query'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { compileRule } from '../src/core/rules-sql'
import { handlers } from '../src/core/features/labels'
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
  // Every migration up to this feature's (tiles read columns from 0007/0008).
  const names = readdirSync(join(APP, 'migrations')).filter((f) => /^00(0\d|1[01])_.*\.sql$/.test(f))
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
