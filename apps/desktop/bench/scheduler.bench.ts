import Database from 'better-sqlite3'
import { tmpdir } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { core } from '../src/core/ctx'
import { Sql, loadMigrations, migrate } from '../src/core/db'
import { jobList, registerTask, startJob, startScheduler, type TaskDef } from '../src/core/scheduler'
import { table, time, type Row } from './report'

/**
 * `pnpm bench`: what the job scheduler itself costs Core's (single) thread while a large import is being indexed.
 * `BENCH_PHOTOS` photos (default 100k) wait for metadata, thumbnails and the AI tasks that run after them; the task
 * bodies only wait, so all CPU time measured is bookkeeping.
 */

const PHOTOS = Number(process.env.BENCH_PHOTOS ?? 100_000)
const RUN_MS = 3000
/** A thumbnail batch takes this long, so the AI tasks catch up and wait for it (as they do with RAW files). */
const THUMB_MS = 40

/** Batches a task has started, and a gate its batches wait at (so a phase starts from a known state). */
interface Probe {
  photos: number
  open: boolean
  waiting: (() => void)[]
}

function task(name: string, resource: TaskDef['resource'], priority: number, batch: number, after?: string[], ms = 0): Probe {
  const st: Probe = { photos: 0, open: true, waiting: [] }
  registerTask({
    name,
    version: '1',
    label: name,
    resource,
    priority,
    batch,
    after,
    background: resource === 'ai',
    enabled: () => true,
    async run(ids) {
      if (!st.open) await new Promise<void>((r) => st.waiting.push(r))
      if (ms) await sleep(ms)
      st.photos += ids.length
    }
  })
  return st
}

it(`scheduler benchmark (${PHOTOS} photos)`, async () => {
  const dir = tmpdir()
  core.env = { userData: dir, resources: dir, catalogDir: dir, cacheDir: dir, modelsDir: dir, logsDir: dir, dev: false }
  // In memory, and never closed: the scheduler has no stop, its timer runs until the benchmark process exits.
  const db = new Database(':memory:')
  migrate(db, loadMigrations())
  core.sql = new Sql(db)
  const ins = db.prepare(`INSERT INTO photos(uuid, media_type, format, imported_at, updated_at) VALUES (?, 'image', 'jpg', 0, 0)`)
  db.transaction(() => {
    for (let i = 0; i < PHOTOS; i++) ins.run(`p${i}`)
  })()

  const meta = task('metadata', 'exif', 10, 24)
  meta.open = false // metadata stays queued: a realistic backlog for the progress counts
  const thumb = task('thumb', 'cpu', 5, 3, undefined, THUMB_MS)
  const ai = [task('faces', 'ai', 40, 4, ['thumb']), task('embed', 'ai', 50, 4, ['thumb']), task('labels', 'ai', 55, 64, ['embed'])]
  startScheduler()

  // Fixed time, so a slow scheduler shows as fewer photos and a busier thread instead of a longer benchmark.
  const elu = performance.eventLoopUtilization()
  const lag = monitorEventLoopDelay({ resolution: 1 })
  lag.enable()
  await sleep(RUN_MS)
  lag.disable()
  const busy = performance.eventLoopUtilization(elu).utilization
  const perSec = (n: number) => Math.round((n * 1000) / RUN_MS)
  const line = [
    `indexing for ${RUN_MS / 1000} s: ${perSec(thumb.photos)} thumbnails/s, AI ${ai.map((t) => perSec(t.photos)).join(' / ')} photos/s`,
    `Core thread busy with bookkeeping ${(busy * 100).toFixed(1)} %, event-loop delay p99 ${(lag.percentile(99) / 1e6).toFixed(1)} ms, max ${(lag.max / 1e6).toFixed(1)} ms`
  ].join('\n')

  const rows: Row[] = []
  expect(ai[0].photos).toBeGreaterThan(0)
  rows.push(await time('job list (progress event, 700 ms timer)', () => `${jobList().length} jobs`, 15))
  const job = startJob('export', { label: 'Export', total: 50 })
  let n = 0
  rows.push(
    await time(
      'export progress: 50 updates',
      () => {
        for (let i = 0; i < 50; i++) job.update({ done: ++n })
        return `${n} files`
      },
      2,
      0
    )
  )
  job.end()

  // The benchmark report is this file's output.
  // oxlint-disable-next-line no-console
  console.log(`${line}\n\n${table(rows)}`)
}, 300_000)
