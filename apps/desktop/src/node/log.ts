import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

type Level = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }

const isLevel = (s: string | undefined): s is Level => !!s && Object.hasOwn(ORDER, s)
const envLevel = process.env.CK_LOG_LEVEL

let file: string | null = null
let minLevel: Level = isLevel(envLevel) ? envLevel : 'info'
let proc = 'proc'

/** Tiny JSON-lines logger (no deps). One file per process, rotated at 10 MB. */
export function initLog(dir: string, name: string): void {
  proc = name
  try {
    mkdirSync(dir, { recursive: true })
    file = join(dir, `${name}.log`)
    try {
      if (statSync(file).size > 10 * 1024 * 1024) renameSync(file, `${file}.1`)
    } catch {
      /* no previous log */
    }
  } catch {
    // Unwritable logs dir: keep logging to stderr only (the supervisor forwards it); nowhere else to report.
    file = null
  }
}

export function setLogLevel(l: Level): void {
  minLevel = l
}

function write(level: Level, msg: string, extra?: unknown): void {
  if (ORDER[level] < ORDER[minLevel]) return
  const rec: Record<string, unknown> = { t: new Date().toISOString(), p: proc, level, msg }
  if (extra !== undefined) rec.x = extra instanceof Error ? { message: extra.message, stack: extra.stack } : extra
  const line = JSON.stringify(rec)
  // The logger is the one sanctioned console sink (child stdout/stderr is forwarded by the supervisor).
  // oxlint-disable-next-line no-console
  if (level === 'error' || level === 'warn') console.error(line)
  // oxlint-disable-next-line no-console
  else if (process.env.CK_DEV) console.log(line)
  if (file) {
    try {
      appendFileSync(file, line + '\n')
    } catch {
      /* disk full: drop log line */
    }
  }
}

export const log = {
  debug: (m: string, x?: unknown) => write('debug', m, x),
  info: (m: string, x?: unknown) => write('info', m, x),
  warn: (m: string, x?: unknown) => write('warn', m, x),
  error: (m: string, x?: unknown) => write('error', m, x)
}
