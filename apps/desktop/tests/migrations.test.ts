import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { loadMigrations, migrate } from '../src/core/db'

describe('catalog migrations', () => {
  it('are numbered contiguously (a gap would make a later-added file silently never run)', () => {
    const versions = loadMigrations().map((m) => m.version)
    expect(versions).toEqual(versions.map((_, i) => i + 1))
  })

  it('apply cleanly in order on an empty catalog and are idempotent on re-run', () => {
    const db = new Database(':memory:')
    const all = loadMigrations()
    migrate(db, all)
    expect(db.pragma('user_version', { simple: true })).toBe(all.at(-1)!.version)
    expect(db.pragma('foreign_key_check')).toEqual([])
    migrate(db, all)
    expect((db.prepare('SELECT count(*) AS n FROM schema_migrations').get() as { n: number }).n).toBe(all.length)
  })
})
