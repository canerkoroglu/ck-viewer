import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import type { Database as DB } from 'better-sqlite3'
import { loadLegacyMigrations, loadMigrations, migrate, pendingMigrations } from '../src/core/db'

/**
 * New catalogs are created from the single `NNNN_init.sql` baseline in migrations/; catalogs made before it are
 * upgraded with the step-by-step history in migrations/legacy. Both must end in exactly the same schema.
 */

const current = loadMigrations()
const legacy = loadLegacyMigrations()
const init = current[0]

/** Schema objects with whitespace and comments normalised (ALTER-added columns are laid out differently in the init). */
function schema(db: DB): string[] {
  const norm = (sql: string) =>
    sql
      .replace(/--[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      .replace(/\s*([(),])\s*/g, '$1')
      .replace(/"(\w+)"/g, '$1')
      .trim()
  return (
    db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'`).all() as {
      type: string
      name: string
      tbl_name: string
      sql: string
    }[]
  )
    .map((r) => `${r.type} ${r.name} ON ${r.tbl_name}: ${norm(r.sql)}`)
    .sort()
}
const seeds = (db: DB) => ({
  settings: db.prepare(`SELECT key, value FROM settings ORDER BY key`).all(),
  tags: db.prepare(`SELECT id, name, kind, path FROM tags ORDER BY id`).all(),
  closure: db.prepare(`SELECT * FROM tag_closure ORDER BY ancestor_id`).all(),
  uuids: (db.prepare(`SELECT count(DISTINCT uuid) AS n FROM tags`).get() as { n: number }).n
})

function fresh(): DB {
  const db = new Database(':memory:')
  migrate(db, current, undefined, legacy)
  return db
}

describe('catalog migrations', () => {
  it('keep one init baseline here and a contiguous history in legacy/ that ends at it', () => {
    expect(init.name).toBe('init')
    expect(current.map((m) => m.version)).toEqual(current.map((_, i) => init.version + i))
    expect(legacy.map((m) => m.version)).toEqual(legacy.map((_, i) => i + 1))
    expect(legacy.at(-1)!.version).toBe(init.version)
  })

  it('create a new catalog from the init in one step, idempotently', () => {
    const db = fresh()
    expect(db.pragma('user_version', { simple: true })).toBe(current.at(-1)!.version)
    expect(db.pragma('foreign_key_check')).toEqual([])
    expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual(current.map((m) => ({ version: m.version })))
    migrate(db, current, undefined, legacy)
    expect((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n).toBe(current.length)
  })

  it('init and the legacy history (plus later steps) produce the same schema and seed rows', () => {
    const a = fresh()
    // The history up to the baseline, then whatever came after it (an old catalog opened by this build).
    const b = new Database(':memory:')
    migrate(b, legacy)
    migrate(b, current, undefined, legacy)
    expect(schema(a)).toEqual(schema(b))
    expect(seeds(a)).toEqual(seeds(b))
    expect(seeds(a).uuids).toBe(8)
  })

  it('upgrade a catalog from every earlier version to the same schema', () => {
    const target = schema(fresh())
    for (let v = 1; v < init.version; v++) {
      const db = new Database(':memory:')
      migrate(
        db,
        legacy.filter((m) => m.version <= v)
      )
      expect(db.pragma('user_version', { simple: true })).toBe(v)
      migrate(db, current, undefined, legacy)
      expect(db.pragma('user_version', { simple: true })).toBe(current.at(-1)!.version)
      expect(schema(db), `from version ${v}`).toEqual(target)
      expect(db.pragma('foreign_key_check')).toEqual([])
    }
    // 20 catalogs built and upgraded: seconds under a busy parallel run.
  }, 60_000)

  it('refuse to guess when the history needed for an old catalog is missing', () => {
    expect(() => pendingMigrations(5, current, legacy.slice(0, 10))).toThrow(/No upgrade path/)
    expect(pendingMigrations(0, current, legacy)).toEqual(current)
    expect(pendingMigrations(init.version, current, legacy)).toEqual(current.slice(1))
  })
})
