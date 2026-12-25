import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { JobDTO } from '@shared/types'
import { WIC_EXTS } from '@shared/formats'
import { core } from './ctx'
import { setting } from './settings'
import { log } from '../node/log'
import { chunks, qs } from './util'

/**
 * Job scheduler (SYSTEM_ARCHITECTURE §6). Work items are (task, photo) rows in processing_state;
 * resumability comes from that table, not from checkpoints. Feature modules register TaskDefs.
 * Library-wide passes that are not per-photo tasks (exports, imports, duplicate/event/stack passes) register a
 * job handle with `startJob` so the job center can show, pause and cancel them too.
 *
 * The table stays the source of truth, but it is not searched for every batch: with a large import queued, finding out
 * that nothing is ready yet (all rows still wait for their thumbnail) or counting the rows reads the whole queue. Each
 * task therefore keeps the photos it knows to be ready (`Ready`), and the counts are carried along between recounts.
 */

export type Resource = 'io' | 'exif' | 'cpu' | 'ai'

export interface TaskDef {
  name: string
  /** Bump to re-run the task for every photo (stale rows become pending). */
  version: string
  /** Job center label, read whenever the job list is published: resolve the text there (a getter), not at import. */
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
  /** Photos that are cheapest to do right now, best first: taken before the rest of the queue. */
  prefer?: () => number[]
  /** Background tasks wait on battery (`perf.pauseOnBattery`) and while the Mac is in use (`perf.onlyWhenIdle`). */
  background?: boolean
  /**
   * Process a batch. Return a map photoId → error message (or null for success) for items that
   * should not simply be marked done; missing ids are marked done. `signal` aborts when the task is cancelled.
   */
  run(ids: number[], ctx: { signal: AbortSignal }): Promise<Map<number, string | null> | void>
}

/** Concurrent batches per resource for the `perf.workers` setting (read on every tick, so changes apply live). */
export function resourceLimits(workers: number): Record<Resource, number> {
  const w = Math.max(1, Math.floor(workers))
  return { io: Math.min(2, w), exif: w, cpu: w, ai: 1 }
}

/** Seconds without keyboard/mouse input after which the Mac counts as idle for `perf.onlyWhenIdle`. */
export const IDLE_AFTER_SEC = 60

export interface HoldInput {
  onBattery: boolean
  /** System idle time reported by main (Infinity until the first report). */
  idleSec: number
  pauseOnBattery: boolean
  onlyWhenIdle: boolean
}

/** Why background tasks are held back right now; null = they may run. */
export function holdReason(s: HoldInput): JobDTO['hold'] {
  if (s.pauseOnBattery && s.onBattery) return 'battery'
  if (s.onlyWhenIdle && s.idleSec < IDLE_AFTER_SEC) return 'active'
  return null
}

const MAX_ATTEMPTS = 3
/** `job_pauses.kind` meaning "everything". */
const ALL = '*'
/** Ready photos one queue scan fetches (many batches' worth). */
const SCAN = 256
/** Known-ready photos kept per task; beyond that they are dropped and found again by a scan. */
const MAX_READY = 2000
/** Ready photos checked per query while a batch is put together. */
const CHECK = 64
/** After this long the table is counted, and an idle scheduler looks for work, in case rows changed elsewhere. */
const RECHECK_MS = 5000
/** Least time between two progress events caused by `JobHandle.update` (a file copy may report 100s per second). */
const PROGRESS_MS = 100

interface Stat {
  remaining: number
  done: number
  failed: number
  rate: number
  lastDoneAt: number
}

/** What is known about a task's queue, so that a batch can be picked without searching the table. */
interface Ready {
  /** Photos that were ready when last seen, or may have become so; each is checked again when it is picked. */
  ids: Set<number>
  /** The last scan reached the end of the queue: any other photo that becomes ready is offered through `ids`. */
  complete: boolean
  /** None of the visible (boosted) photos has work here that could start. */
  boostIdle: boolean
}

const tasks = new Map<string, TaskDef>()
const ready = new Map<string, Ready>()
const stats = new Map<string, Stat>()
const inflight = new Map<string, Set<number>>()
const controllers = new Map<string, Set<AbortController>>()
/** Cancelled tasks whose in-flight batches are still finishing. */
const cancelling = new Set<string>()
const running: Record<Resource, number> = { io: 0, exif: 0, cpu: 0, ai: 0 }
const boosted = new Map<number, number>() // photoId → boost time
let paused = false
/** Paused task names and external job kinds (persisted in job_pauses). */
const pausedKinds = new Set<string>()
let onBattery = false
let idleSec = Number.POSITIVE_INFINITY
let tickScheduled = false
let progressTimer: ReturnType<typeof setInterval> | null = null
let started = false

export function registerTask(def: TaskDef): void {
  tasks.set(def.name, def)
  inflight.set(def.name, new Set())
  controllers.set(def.name, new Set())
  ready.set(def.name, { ids: new Set(), complete: false, boostIdle: false })
  stats.set(def.name, { remaining: 0, done: 0, failed: 0, rate: 0, lastDoneAt: 0 })
  if (started) {
    backfill(def.name)
    kick()
  }
}

export function getTask(name: string): TaskDef | undefined {
  return tasks.get(name)
}

/** These photos may be ready for `task` now. */
function offer(task: string, ids: Iterable<number>): void {
  const r = ready.get(task)!
  for (const id of ids) {
    r.ids.add(id)
    if (boosted.has(id)) r.boostIdle = false
  }
  if (r.ids.size > MAX_READY) rescan(task)
}

/** Forget what is known about the task's queue: the next pick searches the table. */
function rescan(task: string): void {
  const r = ready.get(task)!
  r.ids.clear()
  r.complete = false
  r.boostIdle = false
}

const dependents = (task: string): TaskDef[] => [...tasks.values()].filter((d) => d.after?.includes(task))

/** `task` has finished with these photos: the tasks that wait for it may start on them. */
function release(task: string, ids: number[]): void {
  // While a queue is not fully scanned its next scan finds them anyway.
  for (const d of dependents(task)) if (ready.get(d.name)!.complete) offer(d.name, ids)
}

/** Report photos whose rows of `task` were marked done outside a batch (work done on demand). */
export function settled(task: string, ids: number[]): void {
  if (!tasks.has(task)) return
  countsStale = true
  release(task, ids)
  kick()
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
    queued(task, core.sql.db.prepare(`${base} ON CONFLICT(task, photo_id) ${conflict}`).run(task, def.version, now).changes)
    rescan(task)
  } else {
    core.sql.tx(() => {
      for (const chunk of chunks(ids)) {
        const insert = core.sql.db.prepare(`${base} AND p.id IN (${qs(chunk.length)}) ON CONFLICT(task, photo_id) ${conflict}`)
        queued(task, insert.run(task, def.version, now, ...chunk).changes)
      }
    })
    offer(task, ids)
  }
  kick()
}

/** Up to `n` rows of `task` became pending (some may have been already: the next count corrects that). */
function queued(task: string, n: number): void {
  if (!n) return
  stats.get(task)!.remaining += n
  countsStale = true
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
  dropped(task)
  publish()
}

/** Queued rows of `task` were deleted: nothing waits for them any more. */
function dropped(task: string): void {
  countsStale = true
  if (tasks.has(task)) rescan(task)
  for (const d of dependents(task)) rescan(d.name)
}

/** Viewport-driven priority (SYSTEM_ARCHITECTURE §4.1 ordering rule 3). */
export function boost(ids: number[]): void {
  const now = Date.now()
  for (const id of ids) {
    boosted.delete(id)
    boosted.set(id, now)
  }
  while (boosted.size > 3000) boosted.delete(boosted.keys().next().value!)
  for (const r of ready.values()) r.boostIdle = false
  kick()
}

const isKindPaused = (kind: string): boolean => paused || pausedKinds.has(kind)

function savePause(kind: string, on: boolean): void {
  try {
    if (on) core.sql.q('INSERT OR REPLACE INTO job_pauses(kind, paused_at) VALUES (?, ?)').run(kind, Date.now())
    else core.sql.q('DELETE FROM job_pauses WHERE kind = ?').run(kind)
  } catch (err) {
    // The pause still applies for this session; only its persistence across a restart is lost.
    log.warn('job pause not persisted', { kind, err: String(err) })
  }
}

function loadPauses(): void {
  for (const kind of core.sql.col<string>('SELECT kind FROM job_pauses')) {
    if (kind === ALL) paused = true
    else pausedKinds.add(kind)
  }
}

/** Pause/resume everything (no kind) or one task / external job kind. Persists across Core restarts. */
export function setPaused(v: boolean, kind?: string): void {
  if (kind) {
    if (v) pausedKinds.add(kind)
    else pausedKinds.delete(kind)
  } else paused = v
  savePause(kind ?? ALL, v)
  wakeExternal()
  publish()
  kick()
}

function currentHold(): JobDTO['hold'] {
  return holdReason({ onBattery, idleSec, pauseOnBattery: setting('perf.pauseOnBattery'), onlyWhenIdle: setting('perf.onlyWhenIdle') })
}

/** Power source and system idle time, forwarded by main (powerMonitor). */
export function setPowerState(p: { onBattery?: boolean; idleSec?: number }): void {
  const before = currentHold()
  if (p.onBattery !== undefined) onBattery = p.onBattery
  if (p.idleSec !== undefined) idleSec = p.idleSec
  if (currentHold() !== before) {
    publish()
    kick()
  }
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

/** Which of these photos the task could start on now. */
function startable(def: TaskDef, ids: number[]): Set<number> {
  return new Set(
    core.sql.col(
      `SELECT s.photo_id FROM processing_state s WHERE s.task = ? AND s.status = 'pending'
       AND s.photo_id IN (SELECT value FROM json_each(?)) ${depsSql(def)}`,
      def.name,
      JSON.stringify(ids)
    )
  )
}

/** Fetch the newest ready photos that are not in `busy` from the table. */
function scan(def: TaskDef, r: Ready, busy: Set<number>): void {
  const ids = core.sql.col(
    `SELECT s.photo_id FROM processing_state s WHERE s.task = ? AND s.status = 'pending' ${depsSql(def)}
     AND s.photo_id NOT IN (SELECT value FROM json_each(?))
     ORDER BY s.photo_id DESC LIMIT ?`,
    def.name,
    JSON.stringify([...busy]),
    SCAN
  )
  for (const id of ids) r.ids.add(id)
  r.complete = ids.length < SCAN
}

function pick(def: TaskDef): number[] {
  const busy = inflight.get(def.name)!
  const r = ready.get(def.name)!
  const out = new Set<number>()
  const first = def.prefer?.().filter((id) => !busy.has(id)) ?? []
  if (first.length) {
    const can = startable(def, first)
    for (const id of first) if (can.has(id) && out.size < def.batch) out.add(id)
  }
  // Boosted (visible) photos next, newest boost first.
  if (boosted.size && !r.boostIdle && (def.resource === 'cpu' || def.resource === 'exif')) {
    const recent = [...boosted.keys()]
      .reverse()
      .filter((id) => !busy.has(id))
      .slice(0, 400)
    const pending = startable(def, recent)
    for (const id of recent) if (pending.has(id) && out.size < def.batch) out.add(id)
    r.boostIdle = !pending.size
  }
  while (out.size < def.batch) {
    if (!r.ids.size) {
      if (r.complete) break
      scan(def, r, new Set([...busy, ...out]))
      if (!r.ids.size) break
    }
    // Newest photos first. What cannot start is dropped: `offer` brings it back once that changes.
    const check = [...r.ids].sort((a, b) => b - a).slice(0, CHECK)
    const can = startable(def, check)
    for (const id of check) {
      if (out.size >= def.batch) break
      r.ids.delete(id)
      if (can.has(id) && !busy.has(id)) out.add(id) // A Set: a photo taken above does not count twice.
    }
  }
  return [...out]
}

let tickedAt = 0
function tick(): void {
  tickedAt = Date.now()
  if (paused) return
  const limits = resourceLimits(setting('perf.workers'))
  const hold = currentHold()
  const ordered = [...tasks.values()].sort((a, b) => a.priority - b.priority)
  for (const def of ordered) {
    if (pausedKinds.has(def.name) || !def.enabled()) continue
    if (def.background && hold) continue
    while (running[def.resource] < limits[def.resource]) {
      const ids = pick(def)
      if (!ids.length) break
      void runBatch(def, ids)
    }
  }
}

async function runBatch(def: TaskDef, ids: number[]): Promise<void> {
  const busy = inflight.get(def.name)!
  const acs = controllers.get(def.name)!
  for (const id of ids) busy.add(id)
  running[def.resource]++
  const ac = new AbortController()
  acs.add(ac)
  let result: Map<number, string | null> | void
  let batchError: string | null = null
  try {
    result = await def.run(ids, { signal: ac.signal })
  } catch (err) {
    batchError = err instanceof Error ? err.message : String(err)
    if (!ac.signal.aborted) log.warn(`task ${def.name} batch failed`, { error: batchError, n: ids.length })
  }
  const now = Date.now()
  let ok = 0
  let failed = 0
  let gaveUp = 0
  const again: number[] = []
  try {
    core.sql.tx(() => {
      // Rows of a cancelled task are gone, so these updates are no-ops for it.
      const done = core.sql.q(
        `UPDATE processing_state SET status = 'done', last_error = NULL, updated_at = ? WHERE task = ? AND photo_id = ? AND status = 'pending'`
      )
      const fail = core.sql.q<{ status: string }>(
        `UPDATE processing_state SET status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
         attempts = attempts + 1, last_error = ?, updated_at = ? WHERE task = ? AND photo_id = ? AND status = 'pending' RETURNING status`
      )
      for (const id of ids) {
        const err = batchError ?? (result instanceof Map ? (result.get(id) ?? null) : null)
        if (err) {
          const row = fail.get(err.slice(0, 500), now, def.name, id)
          if (!row) continue
          failed++
          if (row.status === 'failed') gaveUp++
          else again.push(id)
        } else ok += done.run(now, def.name, id).changes
      }
    })
  } catch (err) {
    log.error(`task ${def.name} state update failed`, err)
    // Rolled back: the rows are still pending.
    again.splice(0, again.length, ...ids)
    countsStale = true
  }
  for (const id of ids) busy.delete(id)
  if (again.length) offer(def.name, again)
  release(def.name, ids)
  acs.delete(ac)
  if (!busy.size) cancelling.delete(def.name)
  running[def.resource]--
  const st = stats.get(def.name)!
  const dt = Math.max(1, now - (st.lastDoneAt || now - 1000)) / 1000
  const inst = (ok + failed) / dt
  st.rate = st.rate ? st.rate * 0.8 + inst * 0.2 : inst
  st.lastDoneAt = now
  st.done += ok
  st.failed += failed
  st.remaining = Math.max(0, st.remaining - ok - gaveUp)
  // Items that keep failing get retried with a short delay so one bad file can't hot-loop.
  if (failed && !ok) setTimeout(kick, 2000)
  else kick()
}

/** Rows were queued or removed since the last count. */
let countsStale = true
let countedAt = 0
/** How long the last count took. */
let countMs = 0

/**
 * Bring `Stat.remaining` up to date. Finished batches are subtracted as they end, so the table is only counted again
 * after rows were queued or removed, and now and then for changes made elsewhere. `exact` counts whenever that is due;
 * otherwise counting takes at most about 2 % of the time (an import queues photos continuously).
 */
function refreshRemaining(exact: boolean): void {
  const age = Date.now() - countedAt
  if (countsStale ? exact || age > countMs * 50 : age > RECHECK_MS) recount()
  for (const st of stats.values()) {
    if (!st.remaining) {
      st.done = 0
      st.failed = 0
    }
  }
}

function recount(): void {
  const t0 = performance.now()
  const rows = core.sql.all<{ task: string; n: number }>(`SELECT task, count(*) AS n FROM processing_state WHERE status = 'pending' GROUP BY task`)
  const m = new Map(rows.map((r) => [r.task, r.n]))
  for (const [name, st] of stats) st.remaining = m.get(name) ?? 0
  countsStale = false
  countedAt = Date.now()
  countMs = performance.now() - t0
}

/** Jobs for the job center. `exact`: count the queues first if they changed (see refreshRemaining). */
export function jobList(exact = true): JobDTO[] {
  refreshRemaining(exact)
  const hold = currentHold()
  const out: JobDTO[] = []
  for (const def of tasks.values()) {
    const st = stats.get(def.name)!
    if (!st.remaining && !inflight.get(def.name)!.size) continue
    const waiting = def.background ? hold : null
    const state: JobDTO['state'] = cancelling.has(def.name) ? 'cancelling' : isKindPaused(def.name) ? 'paused' : waiting ? 'waiting' : 'running'
    const rate = Date.now() - st.lastDoneAt > 10000 ? 0 : st.rate
    out.push({
      kind: def.name,
      label: def.label,
      done: st.done,
      total: st.done + st.remaining,
      failed: st.failed,
      rate,
      etaSec: rate > 0.01 ? Math.round(st.remaining / rate) : null,
      state,
      hold: state === 'waiting' ? waiting : null,
      pausable: true,
      cancellable: true
    })
  }
  for (const [kind, e] of externalJobs) {
    const state: JobDTO['state'] = e.ac.signal.aborted ? 'cancelling' : e.pausable && isKindPaused(kind) ? 'paused' : 'running'
    out.push({ kind, ...e.progress, state, hold: null, pausable: e.pausable, cancellable: e.cancellable })
  }
  return out
}

let lastPublished = ''
let publishedAt = 0
let publishTimer: ReturnType<typeof setTimeout> | null = null

function publish(): void {
  if (publishTimer) clearTimeout(publishTimer)
  publishTimer = null
  publishedAt = Date.now()
  const list = jobList(false)
  const key = JSON.stringify(list.map((j) => [j.kind, j.label, j.done, j.total, j.state, j.hold]))
  if (key === lastPublished) return
  lastPublished = key
  core.emit('jobs.progress', list)
}

/** Publish progress now, or shortly when that just happened (the latest state is always sent). */
function publishSoon(): void {
  if (publishTimer) return
  const wait = publishedAt + PROGRESS_MS - Date.now()
  if (wait <= 0) return publish()
  publishTimer = setTimeout(publish, wait)
  publishTimer.unref?.()
}

/** Task whose queue `rescanNext` searched last. */
let rescanned = ''
/**
 * Safety net for rows that were changed without the scheduler noticing: every progress interval, one task with queued
 * work forgets what it knows and searches its queue again when it next picks a batch.
 */
function rescanNext(): void {
  const names = [...tasks.keys()].filter((n) => stats.get(n)!.remaining > 0)
  if (!names.length) return
  rescanned = names[(names.indexOf(rescanned) + 1) % names.length]
  rescan(rescanned)
  if (Date.now() - tickedAt > RECHECK_MS) kick()
}

// ---- External jobs ---------------------------------------------------------------------------------------------

/** Thrown by `JobHandle.checkpoint()` once the job was cancelled from the job center. */
export class JobCancelled extends RpcError {
  constructor() {
    super('CANCELLED', t('core.jobs.cancelled'))
  }
}

export interface JobProgress {
  label: string
  done: number
  total: number
  failed: number
  rate: number
  etaSec: number | null
}

export interface JobOptions {
  label: string
  total?: number
  /** The job calls `checkpoint()` between work units (default true). */
  pausable?: boolean
  /** The job stops at its next `checkpoint()` / watches `signal` (default true). */
  cancellable?: boolean
}

export interface JobHandle {
  /** Aborted when the job is cancelled (for work that takes an AbortSignal). */
  readonly signal: AbortSignal
  readonly cancelled: boolean
  update(p: Partial<JobProgress>): void
  /** Call between work units: waits while the job (or everything) is paused; throws JobCancelled once cancelled. */
  checkpoint(): Promise<void>
  /** Removes the job from the job center. */
  end(): void
}

interface External {
  progress: JobProgress
  pausable: boolean
  cancellable: boolean
  ac: AbortController
  wake: (() => void)[]
}

const externalJobs = new Map<string, External>()

function wakeExternal(): void {
  for (const e of externalJobs.values()) for (const w of e.wake.splice(0)) w()
}

/** Show a non-task job in the job center (replacing one of the same kind) and get its pause/cancel handle. */
export function startJob(kind: string, opts: JobOptions): JobHandle {
  const e: External = {
    progress: { label: opts.label, done: 0, total: opts.total ?? 1, failed: 0, rate: 0, etaSec: null },
    pausable: opts.pausable ?? true,
    cancellable: opts.cancellable ?? true,
    ac: new AbortController(),
    wake: []
  }
  externalJobs.set(kind, e)
  publish()
  return {
    signal: e.ac.signal,
    get cancelled() {
      return e.ac.signal.aborted
    },
    update(p) {
      Object.assign(e.progress, p)
      publishSoon()
    },
    async checkpoint() {
      for (;;) {
        if (e.ac.signal.aborted) throw new JobCancelled()
        if (!e.pausable || !isKindPaused(kind)) return
        const { promise, resolve } = Promise.withResolvers<void>()
        e.wake.push(resolve)
        await promise
      }
    },
    end() {
      if (externalJobs.get(kind) !== e) return
      externalJobs.delete(kind)
      for (const w of e.wake.splice(0)) w()
      publish()
    }
  }
}

/**
 * Cancel a job. Tasks: queued work is dropped (it is queued again at the next launch or when the photos change) and
 * in-flight batches are aborted. External jobs stop at their next checkpoint, and a pause on their kind is lifted (else
 * the next job of that kind would start paused, also after a restart).
 */
export function cancelJob(kind: string): void {
  const ext = externalJobs.get(kind)
  if (ext) {
    if (!ext.cancellable) throw new RpcError('VALIDATION', t('core.jobs.cannotCancel', { label: ext.progress.label }))
    ext.ac.abort()
    if (pausedKinds.delete(kind)) savePause(kind, false)
    for (const w of ext.wake.splice(0)) w()
    publish()
    return
  }
  if (!tasks.has(kind)) throw new RpcError('NOT_FOUND', t('core.jobs.noSuchJob'))
  core.sql.q(`DELETE FROM processing_state WHERE task = ? AND status = 'pending'`).run(kind)
  dropped(kind)
  const acs = controllers.get(kind)!
  if (acs.size) cancelling.add(kind)
  for (const ac of acs) ac.abort()
  log.info('task cancelled', { task: kind })
  publish()
}

export function startScheduler(): void {
  if (started) return
  started = true
  loadPauses()
  // Previously failed items with attempts left, and items interrupted by a crash, become pending again.
  core.sql.q(`UPDATE processing_state SET status = 'pending' WHERE status = 'failed' AND attempts < ${MAX_ATTEMPTS}`).run()
  // Windows opens these with codecs that an app update or the user may have added since they failed.
  if (process.platform === 'win32') {
    core.sql
      .q(
        `UPDATE processing_state SET status = 'pending', attempts = 0, last_error = NULL WHERE status = 'failed'
         AND photo_id IN (SELECT id FROM photos WHERE thumb_rev < 2 AND format IN (${qs(WIC_EXTS.length)}))`
      )
      .run(...WIC_EXTS)
  }
  for (const name of tasks.keys()) backfill(name)
  // New/changed photos get every enabled task queued (forced: content may have changed).
  core.hooks.on('photos.added', ({ ids }) => {
    for (const name of tasks.keys()) enqueue(name, ids, true)
  })
  // Worker count, battery and idle policies are read on every tick: apply changes right away.
  core.hooks.on('settings.changed', ({ key }) => {
    if (!key.startsWith('perf.')) return
    publish()
    kick()
  })
  progressTimer = setInterval(() => {
    publish()
    rescanNext()
  }, 700)
  progressTimer.unref?.()
  kick()
}

/** Failed items back to pending: all, one task's, or a single photo's (with `task`). */
export function retryFailed(task?: string, photoId?: number): number {
  const where = ["status = 'failed'"]
  const params: unknown[] = []
  if (task) {
    where.push('task = ?')
    params.push(task)
  }
  if (photoId !== undefined) {
    where.push('photo_id = ?')
    params.push(photoId)
  }
  const r = core.sql.q(`UPDATE processing_state SET status = 'pending', attempts = 0, last_error = NULL WHERE ${where.join(' AND ')}`).run(...params)
  countsStale = true
  for (const name of tasks.keys()) if (!task || name === task) rescan(name)
  kick()
  return r.changes
}
