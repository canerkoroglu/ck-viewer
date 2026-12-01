import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { hostname, uptime } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * Exclusive catalog lock (no Electron imports; unit-tested in tests/catalogs.test.ts). One app instance at a time
 * may open a catalog: `catalog.lock` in the catalog folder names the owner (pid, host, boot time) and is refreshed
 * while the catalog is open. A lock is stale, and taken over silently, when its owner is gone:
 * - same host: the process no longer runs, or the Mac restarted since (pid reuse);
 * - another host (a portable catalog last used on another Mac): no heartbeat for STALE_FOREIGN_MS.
 * Otherwise the open is refused; a foreign lock that isn't stale yet can be overridden by the user (`force`).
 */

export const LOCK_FILE = 'catalog.lock'
/** The owner rewrites the lock this often; a lock from another Mac older than STALE_FOREIGN_MS is abandoned. */
export const HEARTBEAT_MS = 60_000
export const STALE_FOREIGN_MS = 10 * 60_000
/** Boot times differing by more than this mean the Mac restarted since the lock was written. */
const BOOT_SLACK_MS = 120_000

const LockSchema = z.object({
  pid: z.number().int(),
  host: z.string(),
  bootedAt: z.number(),
  startedAt: z.number(),
  heartbeatAt: z.number(),
  app: z.string().optional()
})
export type LockInfo = z.output<typeof LockSchema>

export interface LockEnv {
  pid: number
  host: string
  bootedAt: number
  now: number
  /** Whether a process with this pid runs on this host. */
  alive: (pid: number) => boolean
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: the process exists but belongs to another user.
    return err instanceof Error && 'code' in err && err.code === 'EPERM'
  }
}

export function currentLockEnv(): LockEnv {
  const now = Date.now()
  return { pid: process.pid, host: hostname(), bootedAt: now - uptime() * 1000, now, alive: pidAlive }
}

export type LockState =
  { state: 'free' } | { state: 'own'; info: LockInfo } | { state: 'stale'; info: LockInfo | null } | { state: 'held'; info: LockInfo; foreign: boolean }

/** How a lock (null = no lock file) looks to this process. An unreadable lock file counts as stale. */
export function classifyLock(info: LockInfo | null, unreadable: boolean, env: LockEnv): LockState {
  if (!info) return unreadable ? { state: 'stale', info: null } : { state: 'free' }
  if (info.host === env.host) {
    if (Math.abs(info.bootedAt - env.bootedAt) > BOOT_SLACK_MS) return { state: 'stale', info }
    if (info.pid === env.pid) return { state: 'own', info }
    return env.alive(info.pid) ? { state: 'held', info, foreign: false } : { state: 'stale', info }
  }
  return env.now - info.heartbeatAt > STALE_FOREIGN_MS ? { state: 'stale', info } : { state: 'held', info, foreign: true }
}

export function readLock(dir: string): { info: LockInfo | null; unreadable: boolean } {
  let raw: string
  try {
    raw = readFileSync(join(dir, LOCK_FILE), 'utf8')
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return { info: null, unreadable: false }
    return { info: null, unreadable: true }
  }
  try {
    const r = LockSchema.safeParse(JSON.parse(raw))
    return r.success ? { info: r.data, unreadable: false } : { info: null, unreadable: true }
  } catch {
    // Torn write (crash mid-write): treated as stale.
    return { info: null, unreadable: true }
  }
}

export function inspectLock(dir: string, env: LockEnv = currentLockEnv()): LockState {
  const { info, unreadable } = readLock(dir)
  return classifyLock(info, unreadable, env)
}

export type AcquireResult = { ok: true; tookOver: LockInfo | null } | { ok: false; holder: LockInfo; foreign: boolean }

const lockBody = (env: LockEnv, startedAt: number, app?: string): string =>
  JSON.stringify({ pid: env.pid, host: env.host, bootedAt: env.bootedAt, startedAt, heartbeatAt: env.now, app } satisfies LockInfo)

/**
 * Takes the lock unless a live owner holds it. `force` also takes a lock held from another Mac (the user confirmed
 * it isn't open there any more); a lock held by a running process on this Mac is never overridden.
 */
export function acquireLock(dir: string, opts: { force?: boolean; app?: string; env?: LockEnv } = {}): AcquireResult {
  const env = opts.env ?? currentLockEnv()
  const file = join(dir, LOCK_FILE)
  for (let attempt = 0; attempt < 3; attempt++) {
    const st = inspectLock(dir, env)
    if (st.state === 'own') {
      writeFileSync(file, lockBody(env, st.info.startedAt, opts.app))
      return { ok: true, tookOver: null }
    }
    if (st.state === 'held' && !(st.foreign && opts.force)) return { ok: false, holder: st.info, foreign: st.foreign }
    if (st.state !== 'free') rmSync(file, { force: true })
    // Exclusive create: of two instances racing for a free/stale lock, exactly one wins; the other re-inspects.
    let fd: number
    try {
      fd = openSync(file, 'wx')
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'EEXIST') continue
      throw err
    }
    try {
      writeSync(fd, lockBody(env, env.now, opts.app))
    } finally {
      closeSync(fd)
    }
    return { ok: true, tookOver: st.state === 'free' ? null : st.info }
  }
  const st = inspectLock(dir, env)
  if (st.state === 'held') return { ok: false, holder: st.info, foreign: st.foreign }
  throw new Error('catalog lock contended')
}

/** Refreshes the heartbeat of a lock this process owns; false when it was lost (deleted or taken over). */
export function touchLock(dir: string, env: LockEnv = currentLockEnv()): boolean {
  const st = inspectLock(dir, env)
  if (st.state !== 'own') return false
  const file = join(dir, LOCK_FILE)
  writeFileSync(`${file}.tmp`, lockBody(env, st.info.startedAt, st.info.app))
  renameSync(`${file}.tmp`, file)
  return true
}

/** Removes the lock when this process owns it (never someone else's). */
export function releaseLock(dir: string, env: LockEnv = currentLockEnv()): void {
  if (inspectLock(dir, env).state === 'own') rmSync(join(dir, LOCK_FILE), { force: true })
}
