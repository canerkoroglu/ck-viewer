import { useApp } from '../stores/app'
import { errMessage } from './rpc'

/**
 * Renderer error triage (the renderer has no console in production and no log channel of its own):
 * - expected & harmless failures stay `.catch(() => undefined)` / `catch {}` with a comment saying why;
 * - unexpected, non-fatal failures go through {@link reportError} / {@link logged}: kept in a small in-memory
 *   journal that error boundaries attach to their "Copy details" text;
 * - user-visible failures go through {@link toastError} (journal + error toast).
 */

export interface ErrorRecord {
  at: number
  context: string
  message: string
  stack?: string
}

const JOURNAL_SIZE = 50
const journal: ErrorRecord[] = []

/** Record an unexpected, non-fatal error (no UI). */
export function reportError(context: string, e: unknown): void {
  journal.push({ at: Date.now(), context, message: errMessage(e), stack: e instanceof Error ? e.stack : undefined })
  if (journal.length > JOURNAL_SIZE) journal.splice(0, journal.length - JOURNAL_SIZE)
}

/** Most recent reported errors, oldest first. */
export const recentErrors = (): readonly ErrorRecord[] => journal

/**
 * `.catch(logged('sidebar.folders'))`: record the failure and resolve to `undefined`,
 * or to `fallback` with `.catch(logged('photo.detail', null))`.
 */
export function logged(context: string): (e: unknown) => undefined
export function logged<T>(context: string, fallback: T): (e: unknown) => T
export function logged<T>(context: string, fallback?: T): (e: unknown) => T | undefined {
  return (e) => {
    reportError(context, e)
    return fallback
  }
}

/** A failure the user must see: record it and show its message as an error toast. */
export function toastError(e: unknown, context = 'action'): void {
  reportError(context, e)
  useApp.getState().toast(errMessage(e), 'error')
}

/** Plain-text error details for bug reports (error, component stack, recent journal). */
export function errorDetails(where: string, error: unknown, componentStack?: string | null): string {
  const lines = [`CK Viewer — error in ${where}`, `Time: ${new Date().toISOString()}`, `Error: ${errMessage(error)}`]
  if (error instanceof Error && error.stack) lines.push('', 'Stack:', error.stack)
  if (componentStack) lines.push('', 'Component stack:', componentStack.trim())
  if (journal.length) {
    lines.push('', 'Recent errors:')
    for (const r of journal.slice(-10)) lines.push(`${new Date(r.at).toISOString()} [${r.context}] ${r.message}`)
  }
  return lines.join('\n')
}

let installed = false
/** Window-level safety net: uncaught errors and unhandled rejections land in the journal. */
export function installGlobalErrorJournal(): void {
  if (installed) return
  installed = true
  window.addEventListener('error', (e) => reportError('window.error', e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => reportError('unhandledrejection', e.reason))
}
