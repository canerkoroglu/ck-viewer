import { log } from './log'

export interface CrashOptions {
  /** Best-effort synchronous cleanup before exiting (e.g. WAL checkpoint). Errors are logged and ignored. */
  cleanup?: () => void
  /** `exit` (default, Node's own behaviour) or `log` to keep running after an unhandled rejection. */
  onRejection?: 'exit' | 'log'
}

/**
 * Process-level last-resort handlers for utility processes: log, run cleanup once, exit(1) so main's
 * supervisor restarts the process. Install once, right after `initLog`.
 */
export function installCrashHandlers(opts: CrashOptions = {}): void {
  let exiting = false
  const die = (kind: string, err: unknown): void => {
    log.error(kind, err)
    if (exiting) return
    exiting = true
    try {
      opts.cleanup?.()
    } catch (e) {
      log.error('crash cleanup failed', e)
    }
    process.exit(1)
  }
  process.on('uncaughtException', (err) => die('uncaught exception', err))
  process.on('unhandledRejection', (reason) => {
    if (opts.onRejection === 'log') log.error('unhandled rejection', reason)
    else die('unhandled rejection', reason)
  })
}
