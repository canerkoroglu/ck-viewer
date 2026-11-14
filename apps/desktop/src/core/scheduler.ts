import type { JobDTO } from '@shared/types'
import { core } from './ctx'
import { log } from '../node/log'

/**
 * Job scheduler (SYSTEM_ARCHITECTURE §6). Work items are (task, photo) rows in processing_state;
 * resumability comes from that table, not from checkpoints. Feature modules register TaskDefs.
 */

export type Resource = 'io' | 'exif' | 'cpu' | 'ai'

export interface TaskDef {
  name: string
  /** Bump to re-run the task for every photo (stale rows become pending). */
  version: string
  label: string
  resource: Resource
  /** Lower runs first among tasks competing for the same resource. */
  priority: number
  /** Photos per run() call. */
  batch: number
  enabled(): boolean
  /** Optional extra WHERE on `photos p` restricting which photos get work rows. */
  scopeSql?: string
  /** Tasks whose row must be 'done' (or absent) before this task picks a photo. */
  after?: string[]
  /** Background tasks pause on battery / when "only when idle" applies. */
  background?: boolean
  /**
   * Process a batch. Return a map photoId → error message (or null for success) for items that
   * should not simply be marked done; missing ids are marked done.
   */
  run(ids: number[], ctx: { signal: AbortSignal }): Promise<Map<number, string | null> | void>
}

const LIMITS: Record<Resource, number> = { io: 2, exif: 3, cpu: 3, ai: 1 }
const MAX_ATTEMPTS = 3

interface Stat {
  remaining: number
  done: number
  failed: number
  rate: number
  lastDoneAt: number
}

const tasks = new Map<string, TaskDef>()
const stats = new Map<string, Stat>()
const inflight = new Map<string, Set<number>>()
const running: Record<Resource, number> = { io: 0, exif: 0, cpu: 0, ai: 0 }
const boosted = new Map<number, number>() // photoId → boost time
let paused = false
const pausedTasks = new Set<string>()
let throttled = false
let tickScheduled = false
let progressTimer: ReturnType<typeof setInterval> | null = null
let started = false

export function registerTask(def: TaskDef): void {
  tasks.set(def.name, def)
  inflight.set(def.name, new Set())
  stats.set(def.name, { remaining: 0, done: 0, failed: 0, rate: 0, lastDoneAt: 0 })
  if (started) {
    backfill(def.name)
    kick()
  }
}

export function getTask(name: string): TaskDef | undefined {
  return tasks.get(name)
}

/** Insert/refresh pending rows for the given photos (or all photos in scope when ids is undefined). */
export function enqueue(task: string, ids?: number[], force = false): void {
  const def = tasks.get(task)
  if (!def || !def.enabled()) return
  const now = Date.now()
  const scope = def.scopeSql ? `AND (${def.scopeSql})` : ''
  const conflict = force
    ? `DO UPDATE SET status = 'pending', version = excluded.version, attempts = 0, last_error = NULL, updated_at = excluded.updated_at`
    : `DO UPDATE SET status = 'pending', version = excluded.version, attempts = 0, updated_at = excluded.updated_at
       WHERE processing_state.version <> excluded.version`
  const base = `INSERT INTO processing_state(photo_id, task, version, status, updated_at)
    SELECT p.id, ?, ?, 'pending', ? FROM photos p WHERE 1 ${scope}`
  if (!ids) {
    core.sql.db.prepare(`${base} ON CONFLICT(task, photo_id) ${conflict}`).run(task, def.version, now)
  } else {
    core.sql.tx(() => {
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500)
        core.sql.db
          .prepare(`${base} AND p.id IN (${chunk.map(() => '?').join(',')}) ON CONFLICT(task, photo_id) ${conflict}`)
          .run(task, def.version, now, ...chunk)
      }
    })
  }
  kick()
}

function backfill(task: string): void {
  try {
    enqueue(task)
  } catch (err) {
    log.error(`backfill ${task} failed`, err)
  }
}

/** Remove work rows (e.g. when a feature is disabled). */
export function dequeue(task: string): void {
  core.sql.q(`DELETE FROM processing_state WHERE task = ? AND status IN ('pending','failed')`).run(task)
  publish()
}

/** Viewport-driven priority (SYSTEM_ARCHITECTURE §4.1 ordering rule 3). */
export function boost(ids: number[]): void {
  const now = Date.now()
  for (const id of ids) {
    boosted.delete(id)
    boosted.set(id, now)
  }
  while (boosted.size > 3000) boosted.delete(boosted.keys().next().value!)
  kick()
}

export function setPaused(v: boolean, task?: string): void {
  if (task) {
    if (v) pausedTasks.add(task)
    else pausedTasks.delete(task)
  } else paused = v
  publish()
  kick()
}

export function setThrottled(v: boolean): void {
  throttled = v
  kick()
}

export function kick(): void {
  if (tickScheduled || !started) return
  tickScheduled = true
  setImmediate(() => {
    tickScheduled = false
    tick()
  })
}

function depsSql(def: TaskDef): string {
  if (!def.after?.length) return ''
  return def.after
    .map(
      (d) => `AND NOT EXISTS (SELECT 1 FROM processing_state d WHERE d.task = '${d.replace(/'/g, '')}' AND d.photo_id = s.photo_id AND d.status = 'pending')`
    )
    .join(' ')
}

function pick(def: TaskDef): number[] {
  const busy = inflight.get(def.name)!
  const out: number[] = []
  // Boosted (visible) photos first, newest boost first.
  if (boosted.size && (def.resource === 'cpu' || def.resource === 'exif')) {
    const recent = [...boosted.keys()]
      .reverse()
      .filter((id) => !busy.has(id))
      .slice(0, 400)
    if (recent.length) {
      const rows = core.sql.db
        .prepare(
          `SELECT s.photo_id AS id FROM processing_state s WHERE s.task = ? AND s.status = 'pending'
           AND s.photo_id IN (${recent.map(() => '?').join(',')}) ${depsSql(def)}`
        )
        .all(def.name, ...recent) as { id: number }[]
      const set = new Set(rows.map((r) => r.id))
      for (const id of recent) if (set.has(id) && out.length < def.batch) out.push(id)
    }
  }
  if (out.length < def.batch) {
    const exclude = [...busy, ...out]
    const rows = core.sql.db
      .prepare(
        `SELECT s.photo_id AS id FROM processing_state s WHERE s.task = ? AND s.status = 'pending' ${depsSql(def)}
         ${exclude.length ? `AND s.photo_id NOT IN (${exclude.map(() => '?').join(',')})` : ''}
         ORDER BY s.photo_id DESC LIMIT ?`
      )
      .all(def.name, ...exclude, def.batch - out.length) as { id: number }[]
    for (const r of rows) out.push(r.id)
  }
  return out
}

function tick(): void {
  if (paused) return
  const ordered = [...tasks.values()].sort((a, b) => a.priority - b.priority)
  for (const def of ordered) {
    if (pausedTasks.has(def.name) || !def.enabled()) continue
    if (def.background && throttled) continue
    while (running[def.resource] < LIMITS[def.resource]) {
      const ids = pick(def)
      if (!ids.length) break
      void runBatch(def, ids)
    }
  }
}

async function runBatch(def: TaskDef, ids: number[]): Promise<void> {
  const busy = inflight.get(def.name)!
  for (const id of ids) busy.add(id)
  running[def.resource]++
  const ac = new AbortController()
  let result: Map<number, string | null> | void
  let batchError: string | null = null
  try {
    result = await def.run(ids, { signal: ac.signal })
  } catch (err) {
    batchError = err instanceof Error ? err.message : String(err)
    log.warn(`task ${def.name} batch failed`, { error: batchError, n: ids.length })
  }
  const now = Date.now()
  let ok = 0
  let failed = 0
  try {
    core.sql.tx(() => {
      const done = core.sql.q(
        `UPDATE processing_state SET status = 'done', last_error = NULL, updated_at = ? WHERE task = ? AND photo_id = ? AND status = 'pending'`
      )
      const fail = core.sql.q(
        `UPDATE processing_state SET status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
         attempts = attempts + 1, last_error = ?, updated_at = ? WHERE task = ? AND photo_id = ?`
      )
      for (const id of ids) {
        const err = batchError ?? (result instanceof Map ? (result.get(id) ?? null) : null)
        if (err) {
          fail.run(err.slice(0, 500), now, def.name, id)
          failed++
        } else {
          done.run(now, def.name, id)
          ok++
        }
      }
    })
  } catch (err) {
    log.error(`task ${def.name} state update failed`, err)
  }
  for (const id of ids) busy.delete(id)
  running[def.resource]--
  const st = stats.get(def.name)!
  const dt = Math.max(1, now - (st.lastDoneAt || now - 1000)) / 1000
  const inst = (ok + failed) / dt
  st.rate = st.rate ? st.rate * 0.8 + inst * 0.2 : inst
  st.lastDoneAt = now
  st.done += ok
  st.failed += failed
  // Items that keep failing get retried with a short delay so one bad file can't hot-loop.
  if (failed && !ok) setTimeout(kick, 2000)
  else kick()
}

function refreshRemaining(): void {
  const rows = core.sql.q(`SELECT task, count(*) AS n FROM processing_state WHERE status = 'pending' GROUP BY task`).all() as { task: string; n: number }[]
  const m = new Map(rows.map((r) => [r.task, r.n]))
  for (const [name, st] of stats) {
    st.remaining = m.get(name) ?? 0
    if (!st.remaining) {
      st.done = 0
      st.failed = 0
    }
  }
}

export function jobList(): JobDTO[] {
  refreshRemaining()
  const out: JobDTO[] = []
  for (const def of tasks.values()) {
    const st = stats.get(def.name)!
    if (!st.remaining && !inflight.get(def.name)!.size) continue
    const state = paused || pausedTasks.has(def.name) || (def.background && throttled) ? 'paused' : 'running'
    const rate = Date.now() - st.lastDoneAt > 10000 ? 0 : st.rate
    out.push({
      kind: def.name,
      label: def.label,
      done: st.done,
      total: st.done + st.remaining,
      failed: st.failed,
      rate,
      etaSec: rate > 0.01 ? Math.round(st.remaining / rate) : null,
      state
    })
  }
  for (const [kind, job] of externalJobs) out.push({ kind, ...job })
  return out
}

let lastPublished = ''
function publish(): void {
  const list = jobList()
  const key = JSON.stringify(list.map((j) => [j.kind, j.done, j.total, j.state]))
  if (key === lastPublished) return
  lastPublished = key
  core.emit('jobs.progress', list)
}

/** Library-wide passes that are not per-photo tasks (duplicate scans, event recompute, imports). */
const externalJobs = new Map<string, Omit<JobDTO, 'kind'>>()

/** Show (or clear with null) a non-task job in the job center; publishes immediately. */
export function setExternalJob(kind: string, job: Omit<JobDTO, 'kind'> | null): void {
  if (job) externalJobs.set(kind, job)
  else externalJobs.delete(kind)
  publish()
}

export function startScheduler(): void {
  if (started) return
  started = true
  // Previously failed items with attempts left, and items interrupted by a crash, become pending again.
  core.sql.q(`UPDATE processing_state SET status = 'pending' WHERE status = 'failed' AND attempts < ${MAX_ATTEMPTS}`).run()
  for (const name of tasks.keys()) backfill(name)
  // New/changed photos get every enabled task queued (forced: content may have changed).
  core.hooks.on('photos.added', ({ ids }) => {
    for (const name of tasks.keys()) enqueue(name, ids, true)
  })
  progressTimer = setInterval(publish, 700)
  progressTimer.unref?.()
  kick()
}

export function retryFailed(task?: string): number {
  const r = task
    ? core.sql.q(`UPDATE processing_state SET status = 'pending', attempts = 0 WHERE status = 'failed' AND task = ?`).run(task)
    : core.sql.q(`UPDATE processing_state SET status = 'pending', attempts = 0 WHERE status = 'failed'`).run()
  kick()
  return r.changes
}

export function isPaused(): boolean {
  return paused
}
