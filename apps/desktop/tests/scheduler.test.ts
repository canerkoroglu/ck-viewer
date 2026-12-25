import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { setSetting } from '../src/core/settings'
import {
  JobCancelled,
  cancelJob,
  enqueue,
  jobList,
  registerTask,
  setPaused,
  setPowerState,
  settled,
  startJob,
  startScheduler,
  type TaskDef
} from '../src/core/scheduler'

/** Scheduler policies (SYS-03) and job control (SYS-08) on an in-memory catalog. */

/** One event-loop turn: the scheduler ticks on setImmediate, so this lets it pick new batches. */
const tick = () => new Promise<void>((r) => setImmediate(r))
async function until(cond: () => boolean, turns = 5000): Promise<void> {
  for (let i = 0; !cond(); i++) {
    if (i > turns) throw new Error('condition not reached')
    await tick()
  }
}

let sql: Sql
const N = 12

/** A task whose batches block until released; records peak concurrency. */
function blockingTask(name: string, background: boolean) {
  const st = { running: 0, peak: 0, done: 0, release: [] as (() => void)[] }
  const def: TaskDef = {
    name,
    version: '1',
    label: name,
    resource: 'cpu',
    priority: 1,
    batch: 1,
    background,
    enabled: () => true,
    async run() {
      st.running++
      st.peak = Math.max(st.peak, st.running)
      const { promise, resolve } = Promise.withResolvers<void>()
      st.release.push(resolve)
      await promise
      st.running--
      st.done++
    }
  }
  registerTask(def)
  return st
}
const releaseAll = (st: { release: (() => void)[] }) => {
  for (const r of st.release.splice(0)) r()
}

beforeAll(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'ck-sched-'))
  core.env = { userData: tmp, resources: tmp, catalogDir: tmp, cacheDir: tmp, modelsDir: tmp, logsDir: tmp, dev: false }
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db, loadMigrations())
  sql = new Sql(db)
  core.sql = sql
  for (let i = 0; i < N; i++) sql.q(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', 0, 0)`).run(`p${i}`)
  startScheduler()
})

describe('worker limit (perf.workers)', () => {
  it('never runs more cpu batches than the setting, and applies a change live', async () => {
    await setSetting('perf.workers', 2)
    const st = blockingTask('limit', false)
    enqueue('limit')
    await until(() => st.running === 2)
    await tick()
    expect(st.running).toBe(2)
    await setSetting('perf.workers', 3)
    await until(() => st.running === 3)
    while (st.done < N) {
      releaseAll(st)
      await tick()
    }
    expect(st.peak).toBe(3)
  })
})

describe('battery and idle policies', () => {
  it('holds background tasks on battery only while pauseOnBattery is on', async () => {
    await setSetting('perf.pauseOnBattery', true)
    setPowerState({ onBattery: true })
    const st = blockingTask('bg', true)
    enqueue('bg')
    await tick()
    await tick()
    expect(st.running).toBe(0)
    expect(jobList().find((j) => j.kind === 'bg')).toMatchObject({ state: 'waiting', hold: 'battery' })

    await setSetting('perf.pauseOnBattery', false)
    await until(() => st.running > 0)
    expect(jobList().find((j) => j.kind === 'bg')?.state).toBe('running')
    while (st.done < N) {
      releaseAll(st)
      await tick()
    }
    setPowerState({ onBattery: false })
  })

  it('runs background tasks only after the system has been idle with onlyWhenIdle', async () => {
    await setSetting('perf.onlyWhenIdle', true)
    setPowerState({ idleSec: 3 })
    const st = blockingTask('idle', true)
    enqueue('idle')
    await tick()
    await tick()
    expect(st.running).toBe(0)
    expect(jobList().find((j) => j.kind === 'idle')?.hold).toBe('active')
    setPowerState({ idleSec: 120 })
    await until(() => st.running > 0)
    while (st.done < N) {
      releaseAll(st)
      await tick()
    }
    await setSetting('perf.onlyWhenIdle', false)
  })
})

describe('tasks that wait for another task', () => {
  /** A `cpu` task that waits for `after` and records the photos it got. */
  function follower(name: string, after: string[]) {
    const got: number[] = []
    registerTask({
      name,
      version: '1',
      label: name,
      resource: 'ai',
      priority: 1,
      batch: 4,
      after,
      enabled: () => true,
      async run(ids) {
        got.push(...ids)
      }
    })
    return got
  }
  const pendingOf = (task: string) => sql.col(`SELECT photo_id FROM processing_state WHERE task = ? AND status = 'pending'`, task)
  const settle = async () => {
    for (let i = 0; i < 5; i++) await tick()
  }

  it('start on each photo as soon as that task has finished it', async () => {
    const first = blockingTask('first', false)
    const got = follower('second', ['first'])
    await until(() => first.running > 0)
    await settle()
    expect(got).toEqual([])
    while (first.done < N) {
      releaseAll(first)
      await settle()
      const waiting = new Set(pendingOf('first'))
      expect(got.some((id) => waiting.has(id))).toBe(false)
      expect(got).toHaveLength(N - waiting.size)
    }
    expect(new Set(got).size).toBe(N)
  })

  it('pick up new work for photos they have already done', async () => {
    const got = follower('again', [])
    await until(() => got.length === N)
    enqueue('again', got.slice(0, 3), true)
    await until(() => got.length === N + 3)
    expect(got.slice(N).sort()).toEqual(got.slice(0, 3).sort())
  })

  it('start when the work they wait for is cancelled, or was done on demand', async () => {
    const first = blockingTask('slow', false)
    const got = follower('waits', ['slow'])
    await until(() => first.running > 0)
    await settle()
    expect(got).toEqual([])

    const id = pendingOf('slow')[0]
    sql.q(`UPDATE processing_state SET status = 'done' WHERE task = 'slow' AND photo_id = ?`).run(id)
    settled('slow', [id])
    await until(() => got.length > 0)
    expect(got).toEqual([id])

    cancelJob('slow')
    releaseAll(first)
    await until(() => got.length === N)
  })

  it('start with the photos they prefer', async () => {
    const st = blockingTask('order', false)
    await until(() => st.running > 0)
    const got: number[] = []
    registerTask({
      name: 'choosy',
      version: '1',
      label: 'choosy',
      resource: 'ai',
      priority: 1,
      batch: 2,
      prefer: () => [3, 999, 5, 3],
      enabled: () => true,
      async run(ids) {
        got.push(...ids)
      }
    })
    await until(() => got.length === N)
    expect(got.slice(0, 4)).toEqual([3, 5, N, N - 1])
    expect(new Set(got).size).toBe(N)
    cancelJob('order')
    releaseAll(st)
  })

  it('retry a photo that failed, and give up after three attempts', async () => {
    const tries = new Map<number, number>()
    registerTask({
      name: 'flaky',
      version: '1',
      label: 'flaky',
      resource: 'ai',
      priority: 1,
      batch: N,
      enabled: () => true,
      async run(ids) {
        for (const id of ids) tries.set(id, (tries.get(id) ?? 0) + 1)
        // One photo recovers at its second attempt, one never does.
        return new Map(ids.filter((id) => id === 1 || (id === 2 && tries.get(id) === 1)).map((id) => [id, 'broken']))
      }
    })
    await until(() => tries.size === N)
    for (let i = 0; i < 3; i++) {
      enqueue('flaky', [3], true) // Any activity makes the scheduler look again.
      await settle()
    }
    expect([tries.get(1), tries.get(2)]).toEqual([3, 2])
    expect(sql.col(`SELECT photo_id FROM processing_state WHERE task = 'flaky' AND status = 'failed'`)).toEqual([1])
    expect(jobList().some((j) => j.kind === 'flaky')).toBe(false)
  })
})

describe('progress', () => {
  it('counts down as batches finish', async () => {
    const st = blockingTask('counted', false)
    await until(() => st.running > 0)
    expect(jobList().find((j) => j.kind === 'counted')).toMatchObject({ done: 0, total: N })
    releaseAll(st)
    await until(() => st.done > 0 && st.running > 0)
    const left = sql.val(`SELECT count(*) FROM processing_state WHERE task = 'counted' AND status = 'pending'`)!
    expect(left).toBeLessThan(N)
    expect(jobList().find((j) => j.kind === 'counted')).toMatchObject({ done: N - left, total: N })
    while (st.done < N) {
      releaseAll(st)
      await tick()
    }
  })

  it('sends a burst of external updates as a few events, ending with the latest state', async () => {
    const sent: number[] = []
    const emit = core.emit
    core.emit = ((name: string, payload: { kind: string; done: number }[]) => {
      const j = name === 'jobs.progress' ? payload.find((x) => x.kind === 'burst') : undefined
      if (j) sent.push(j.done)
    }) as typeof core.emit
    try {
      const job = startJob('burst', { label: 'Copy', total: 500 })
      for (let i = 1; i <= 500; i++) job.update({ done: i })
      await new Promise((r) => setTimeout(r, 250))
      expect(sent.at(-1)).toBe(500)
      expect(sent.length).toBeLessThan(6)
      job.end()
    } finally {
      core.emit = emit
    }
  })
})

describe('external job control', () => {
  it('cancel stops a running external job at its next checkpoint', async () => {
    const job = startJob('ext', { label: 'External pass', total: 100 })
    let steps = 0
    let cancelled = false
    const loop = (async () => {
      try {
        for (let i = 0; i < 100; i++) {
          await job.checkpoint()
          steps++
          job.update({ done: steps })
          await tick()
        }
      } catch (e) {
        cancelled = e instanceof JobCancelled
      } finally {
        job.end()
      }
    })()
    await until(() => steps >= 3)
    cancelJob('ext')
    expect(jobList().find((j) => j.kind === 'ext')?.state).toBe('cancelling')
    await loop
    expect(cancelled).toBe(true)
    expect(steps).toBeLessThan(100)
    expect(job.signal.aborted).toBe(true)
    expect(jobList().some((j) => j.kind === 'ext')).toBe(false)
  })

  it('pause holds an external job at its checkpoint until resumed', async () => {
    const job = startJob('ext2', { label: 'Another pass' })
    setPaused(true, 'ext2')
    expect(jobList().find((j) => j.kind === 'ext2')?.state).toBe('paused')
    let passed = false
    const p = job.checkpoint().then(() => (passed = true))
    await tick()
    expect(passed).toBe(false)
    setPaused(false, 'ext2')
    await p
    expect(passed).toBe(true)
    job.end()
  })

  it('refuses to cancel a job that cannot stop midway', () => {
    const job = startJob('atomic', { label: 'Atomic', pausable: false, cancellable: false })
    expect(() => cancelJob('atomic')).toThrow(/can't be cancelled/)
    job.end()
  })

  it('cancelling a paused external job lifts the pause for the next job of that kind', async () => {
    const job = startJob('paused-cancel', { label: 'Export' })
    setPaused(true, 'paused-cancel')
    const stopped = job.checkpoint().then(
      () => false,
      (e: unknown) => e instanceof JobCancelled
    )
    cancelJob('paused-cancel')
    expect(await stopped).toBe(true)
    job.end()
    expect(sql.val(`SELECT count(*) FROM job_pauses WHERE kind = 'paused-cancel'`)).toBe(0)
    const next = startJob('paused-cancel', { label: 'Export' })
    expect(jobList().find((j) => j.kind === 'paused-cancel')?.state).toBe('running')
    await next.checkpoint()
    next.end()
  })

  it('cancelling a task drops its queued work', async () => {
    const st = blockingTask('drop', false)
    enqueue('drop')
    await until(() => st.running > 0)
    cancelJob('drop')
    releaseAll(st)
    await until(() => st.running === 0)
    expect(sql.val(`SELECT count(*) FROM processing_state WHERE task = 'drop' AND status = 'pending'`)).toBe(0)
    await tick()
    expect(st.done).toBeLessThan(N)
  })
})

describe('pause persistence', () => {
  it('a paused job kind is still paused after Core restarts', async () => {
    setPaused(true, 'persisted')
    // Fresh module instances simulate a Core restart (in-memory scheduler state gone, catalog kept).
    vi.resetModules()
    const ctx = await import('../src/core/ctx')
    ctx.core.env = core.env
    ctx.core.sql = sql
    const fresh = await import('../src/core/scheduler')
    fresh.startScheduler()
    const job = fresh.startJob('persisted', { label: 'After restart' })
    expect(fresh.jobList().find((j) => j.kind === 'persisted')?.state).toBe('paused')
    job.end()
  })
})
