import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sql } from '../src/core/db'
import { installCrashHandlers } from '../src/node/crash'

describe('Sql typed helpers', () => {
  const make = () => {
    const sql = new Sql(new Database(':memory:'))
    sql.db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO t(name) VALUES ('a'), ('b'), (NULL);`)
    return sql
  }

  it('get/all return declared rows, undefined when no row', () => {
    const sql = make()
    expect(sql.get<{ id: number; name: string }>('SELECT id, name FROM t WHERE id = ?', 2)).toEqual({ id: 2, name: 'b' })
    expect(sql.get('SELECT id FROM t WHERE id = ?', 99)).toBeUndefined()
    expect(sql.all<{ id: number }>('SELECT id FROM t ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
  })

  it('col/val read the first column; aggregates always yield a row', () => {
    const sql = make()
    expect(sql.col('SELECT id FROM t ORDER BY id DESC')).toEqual([3, 2, 1])
    expect(sql.col<string | null>('SELECT name FROM t ORDER BY id')).toEqual(['a', 'b', null])
    expect(sql.val('SELECT count(*) FROM t')).toBe(3)
    expect(sql.val('SELECT id FROM t WHERE id > ?', 10)).toBeUndefined()
    expect(sql.val<number | null>('SELECT max(id) FROM t WHERE id > ?', 10)).toBeNull()
  })

  it('plucked statements do not leak into q() for the same SQL', () => {
    const sql = make()
    const text = 'SELECT id FROM t ORDER BY id'
    expect(sql.col(text)).toEqual([1, 2, 3])
    expect(sql.q<{ id: number }>(text).get()).toEqual({ id: 1 })
    expect(sql.val(text)).toBe(1)
  })
})

describe('installCrashHandlers', () => {
  afterEach(() => vi.restoreAllMocks())

  const capture = () => {
    const handlers = new Map<string, (arg: unknown) => void>()
    vi.spyOn(process, 'on').mockImplementation((event: string | symbol, fn: (...args: unknown[]) => void) => {
      handlers.set(String(event), fn)
      return process
    })
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    return { handlers, exit }
  }

  it('uncaught exception: runs cleanup once and exits 1', () => {
    const { handlers, exit } = capture()
    const cleanup = vi.fn<() => void>()
    installCrashHandlers({ cleanup })
    handlers.get('uncaughtException')?.(new Error('boom'))
    handlers.get('uncaughtException')?.(new Error('again'))
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('cleanup failure still exits; rejections exit by default, only log when asked', () => {
    const a = capture()
    installCrashHandlers({
      cleanup: () => {
        throw new Error('db closed')
      }
    })
    a.handlers.get('unhandledRejection')?.(new Error('nope'))
    expect(a.exit).toHaveBeenCalledWith(1)
    vi.restoreAllMocks()

    const b = capture()
    installCrashHandlers({ onRejection: 'log' })
    b.handlers.get('unhandledRejection')?.(new Error('nope'))
    expect(b.exit).not.toHaveBeenCalled()
  })
})
