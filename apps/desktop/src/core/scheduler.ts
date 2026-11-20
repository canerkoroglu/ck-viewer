import { RpcError } from '@shared/rpc'
import { t } from '@shared/i18n'
import type { JobDTO } from '@shared/types'
import { core } from './ctx'
import { setting } from './settings'
import { log } from '../node/log'
import { chunks, qs } from './util'

/**
 * Job scheduler (SYSTEM_ARCHITECTURE §6). Work items are (task, photo) rows in processing_state;
 * resumability comes from that table, not from checkpoints. Feature modules register TaskDefs.
 * Library-wide passes that are not per-photo tasks (exports, imports, duplicate/event/stack passes) register a
 * job handle with `startJob` so the job center can show, pause and cancel them too.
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
      for (const chunk of chunks(ids)) {
        core.sql.db.prepare(`${base} AND p.id IN (${qs(chunk.length)}) ON CONFLICT(task, photo_id) ${conflict}`).run(task, def.version, now, ...chunk)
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
      const pending = core.sql.db
        .prepare<unknown[], number>(
          `SELECT s.photo_id AS id FROM processing_state s WHERE s.task = ? AND s.status = 'pending'
           AND s.photo_id IN (${qs(recent.length)}) ${depsSql(def)}`
        )
        .pluck()
        .all(def.name, ...recent)
      const set = new Set(pending)
      for (const id of recent) if (set.has(id) && out.length < def.batch) out.push(id)
    }
  }
  if (out.length < def.batch) {
    const exclude = [...busy, ...out]
    const ids = core.sql.db
      .prepare<unknown[], number>(
        `SELECT s.photo_id AS id FROM processing_state s WHERE s.task = ? AND s.status = 'pending' ${depsSql(def)}
         ${exclude.length ? `AND s.photo_id NOT IN (${qs(exclude.length)})` : ''}
         ORDER BY s.photo_id DESC LIMIT ?`
      )
      .pluck()
      .all(def.name, ...exclude, def.batch - out.length)
    for (const id of ids) out.push(id)
  }
  return out
}

function tick(): void {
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
  try {
    core.sql.tx(() => {
      // Rows of a cancelled task are gone, so these updates are no-ops for it.
      const done = core.sql.q(
        `UPDATE processing_state SET status = 'done', last_error = NULL, updated_at = ? WHERE task = ? AND photo_id = ? AND status = 'pending'`
      )
      const fail = core.sql.q(
        `UPDATE processing_state SET status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
         attempts = attempts + 1, last_error = ?, updated_at = ? WHERE task = ? AND photo_id = ? AND status = 'pending'`
      )
      for (const id of ids) {
        const err = batchError ?? (result instanceof Map ? (result.get(id) ?? null) : null)
        if (err) failed += fail.run(err.slice(0, 500), now, def.name, id).changes
        else ok += done.run(now, def.name, id).changes
      }
    })
  } catch (err) {
    log.error(`task ${def.name} state update failed`, err)
  }
  for (const id of ids) busy.delete(id)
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
  // Items that keep failing get retried with a short delay so one bad file can't hot-loop.
  if (failed && !ok) setTimeout(kick, 2000)
  else kick()
}

function refreshRemaining(): void {
  const rows = core.sql.all<{ task: string; n: number }>(`SELECT task, count(*) AS n FROM processing_state WHERE status = 'pending' GROUP BY task`)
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
function publish(): void {
  const list = jobList()
  const key = JSON.stringify(list.map((j) => [j.kind, j.label, j.done, j.total, j.state, j.hold]))
  if (key === lastPublished) return
  lastPublished = key
  core.emit('jobs.progress', list)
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
      publish()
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
  progressTimer = setInterval(publish, 700)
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
  kick()
  return r.changes
}

export function isPaused(): boolean {
  return paused
}
